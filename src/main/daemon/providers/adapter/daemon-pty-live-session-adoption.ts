import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { workspaceOfPtyId } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import type { CheckpointNeeds } from '../checkpointing/daemon-checkpoint-needs'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import type { HistoryReader } from '../../history/restoration/history-reader'
import type { HistoryManager } from '../../history/storage/history-manager'
import { remainingDaemonRequestTimeoutMs } from '../../launch/daemon-request-deadline'
import type { ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyColdRestores } from './daemon-pty-cold-restores'
import type { DaemonPtyHistoryLocks } from './daemon-pty-history-locks'
import type { DaemonPtySessions } from './daemon-pty-sessions'

type LiveSessionAdoptionParts = {
  client: Pick<DaemonClient, 'request'>
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  sessions: Pick<DaemonPtySessions, 'active' | 'wslDistros' | 'wslPaneKeys'>
  locks: DaemonPtyHistoryLocks
  coldRestores: Pick<DaemonPtyColdRestores, 'saveRunningShell'>
  needs: CheckpointNeeds
  ensureConnected: () => Promise<void>
  markSessionDirty: (sessionId: string) => void
}

/** Takes over sessions the daemon kept running while no Orca was attached to them. */
export class DaemonPtyLiveSessionAdoption {
  constructor(private readonly parts: LiveSessionAdoptionParts) {}

  /** Include priorWorktreeIds in validWorktreeIds: renamed worktrees retain session IDs containing their old paths. */
  async reconcileOnStartup(validWorktreeIds: Set<string>): Promise<{
    alive: string[]
    killed: string[]
  }> {
    await this.parts.ensureConnected()
    const result = await this.parts.client.request<ListSessionsResult>('listSessions', undefined)

    const alive: string[] = []
    const killed: string[] = []

    for (const session of result.sessions) {
      if (!session.isAlive) {
        continue
      }
      // Unminted IDs cannot establish workspace membership and are treated as orphans.
      const worktreeId = workspaceOfPtyId(session.sessionId)

      // A teammate's own workspace's terminal lives while the Home it runs in does.
      if (worktreeId === null || !validWorktreeIds.has(physicalWorkspaceOf(worktreeId))) {
        try {
          await this.parts.client.request('kill', { sessionId: session.sessionId })
        } catch {
          /* Orphan cleanup is best-effort. */
        }
        killed.push(session.sessionId)
      } else {
        alive.push(session.sessionId)
        await loadHeadlessEmulator()
        await this.adoptLiveSession(session)
      }
    }

    return { alive, killed }
  }

  /** Recover daemon-only ownership and WSL pane keys before Sleep checkpoints a reopened session. */
  async adoptListedSessionForSleep(sessionId: string, deadlineMs?: number): Promise<void> {
    // Keep seed-failed sessions suspended so a fresh screen cannot overwrite their restore history.
    const needsAdoption =
      !!this.parts.historyManager &&
      !this.parts.historyManager.hasWriter(sessionId) &&
      !this.parts.sessions.active.has(sessionId)
    const needsPaneKey =
      process.platform === 'win32' &&
      !needsAdoption &&
      !this.parts.sessions.wslPaneKeys.has(sessionId) &&
      this.parts.sessions.wslDistros.get(sessionId) !== undefined
    if (!needsAdoption && !needsPaneKey) {
      return
    }
    const result = await this.parts.client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      remainingDaemonRequestTimeoutMs(deadlineMs)
    )
    const session = result.sessions.find((entry) => entry.sessionId === sessionId && entry.isAlive)
    if (session && needsAdoption) {
      await this.adoptLiveSession(session, { activeOnlyIfReconciled: true })
    } else if (session?.wslDistro && session.paneKey) {
      this.parts.sessions.wslPaneKeys.set(sessionId, session.paneKey)
    }
  }

  private async adoptLiveSession(
    session: SessionInfo,
    opts: { activeOnlyIfReconciled?: boolean } = {}
  ): Promise<void> {
    // Include background sessions in the final disconnect checkpoint.
    if (!opts.activeOnlyIfReconciled) {
      this.parts.sessions.active.add(session.sessionId)
    }
    // Sleep reads a WSL shell's folder by what only the daemon still knows about the pane.
    if (session.wslDistro) {
      this.parts.sessions.wslDistros.set(session.sessionId, session.wslDistro)
      if (session.paneKey) {
        this.parts.sessions.wslPaneKeys.set(session.sessionId, session.paneKey)
      }
    }
    await this.reconcileLiveSessionHistory(session).catch((err) =>
      console.warn('[history] live-session reconciliation failed:', session.sessionId, err)
    )
    // Why after: an exit seen during the reconcile closed the writer; that session is not live.
    if (opts.activeOnlyIfReconciled && this.parts.historyManager?.hasWriter(session.sessionId)) {
      this.parts.sessions.active.add(session.sessionId)
    }
  }

  private async reconcileLiveSessionHistory(session: SessionInfo): Promise<void> {
    const historyManager = this.parts.historyManager
    const historyReader = this.parts.historyReader
    if (!historyManager || !historyReader) {
      return
    }
    await this.parts.locks.run(session.sessionId, async () => {
      if (historyManager.hasWriter(session.sessionId)) {
        return
      }
      const probe = await historyReader.probeRestorableHistoryAsync(session.sessionId)
      if (probe.status === 'unreadable') {
        return
      }
      if (probe.status === 'none') {
        await historyManager.openSession(session.sessionId, {
          cwd: session.cwd ?? '',
          cols: session.cols,
          rows: session.rows
        })
      } else {
        const recoveryFreeze = await historyManager.freezeForRecovery(session.sessionId)
        try {
          const detection = await historyReader.detectColdRestoreState(session.sessionId, {
            wslDistro: session.wslDistro ?? undefined
          })
          if (
            detection.status === 'unreadable' ||
            (detection.status === 'restored' && detection.hasUnreadableRecovery)
          ) {
            this.parts.coldRestores.saveRunningShell(
              session.sessionId,
              {},
              {
                freeze: recoveryFreeze,
                unreadableSessionId: session.sessionId,
                damaged: !detection.couldNotRead,
                identityChanged: false
              },
              detection.status === 'restored' ? detection.restoreInfo : null,
              { cwd: session.cwd ?? undefined, cols: session.cols, rows: session.rows }
            )
            return
          }
          historyManager.reopenSession(session.sessionId, recoveryFreeze)
        } finally {
          historyManager.abandonRecoveryFreeze(recoveryFreeze)
        }
      }
      if (historyManager.hasWriter(session.sessionId)) {
        this.parts.needs.full.add(session.sessionId)
        this.parts.needs.continuity.add(session.sessionId)
        this.parts.needs.lastFullAt.delete(session.sessionId)
        this.parts.markSessionDirty(session.sessionId)
      }
    })
  }
}
