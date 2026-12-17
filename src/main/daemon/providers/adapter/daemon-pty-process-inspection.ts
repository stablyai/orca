import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { DaemonLaunchNoteChange } from '../../protocol/daemon-launch-note-protocol'
import {
  PTY_FOREGROUND_OBSERVATION_PROTOCOL_VERSION,
  COMPLETION_PROCESS_INSPECTION_PROTOCOL_VERSION,
  IDLE_FENCED_TERMINATION_PROTOCOL_VERSION,
  GET_FOREGROUND_PROCESS_PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import { DaemonPtyBufferSnapshots } from '../checkpointing/daemon-pty-buffer-snapshots'
import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'

import type { GetSnapshotResult, ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import type { ColdRestoreDetection } from '../../history/restoration/terminal-history-cold-restore-info'
import { resolveDaemonSessionScrollbackRows } from '../../sessions/daemon-session-scrollback-window'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import type { PtyProcessInspectionOptions } from '../../../providers/pty/process-inspection'

import {
  type TerminalProcessInspection as PtyProcessInspection,
  clientOnlyUnverifiableInspection
} from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { remainingDaemonRequestTimeoutMs } from '../../launch/daemon-request-deadline'

export abstract class DaemonPtyProcessInspection extends DaemonPtyBufferSnapshots {
  // Detached daemon PTYs can host agents; cleanup must not treat every foreground process as an idle shell.
  protected hasChildProcessesFromForeground(foregroundProcess: string | null): boolean {
    return foregroundProcess !== null && !isShellProcess(foregroundProcess)
  }

  async hasChildProcesses(id: string): Promise<boolean> {
    if (this.protocolVersion < GET_FOREGROUND_PROCESS_PROTOCOL_VERSION) {
      return true
    }
    return this.hasChildProcessesFromForeground(await this.getForegroundProcess(id))
  }

  supportsForegroundObservation(_id: string): boolean {
    return this.protocolVersion >= PTY_FOREGROUND_OBSERVATION_PROTOCOL_VERSION
  }

  async inspectProcess(
    id: string,
    options?: PtyProcessInspectionOptions
  ): Promise<PtyProcessInspection> {
    if (
      this.protocolVersion < GET_FOREGROUND_PROCESS_PROTOCOL_VERSION ||
      (options?.runningWorkSinceMs !== undefined &&
        this.protocolVersion < IDLE_FENCED_TERMINATION_PROTOCOL_VERSION)
    ) {
      return clientOnlyUnverifiableInspection('old_host')
    }
    if (this.protocolVersion < COMPLETION_PROCESS_INSPECTION_PROTOCOL_VERSION) {
      // Pre-v27 daemons need client-side inspection; preserve transport errors to avoid false idle completion.
      const { foregroundProcess } = await this.client.request<{
        foregroundProcess: string | null
      }>('getForegroundProcess', { sessionId: id })
      return {
        foregroundProcess,
        hasChildProcesses: this.hasChildProcessesFromForeground(foregroundProcess)
      }
    }
    const inspection = await this.client.request<PtyProcessInspection>(
      'inspectProcess',
      {
        sessionId: id,
        ...(options?.expectedIncarnationId
          ? { expectedIncarnationId: options.expectedIncarnationId }
          : {}),
        ...(options?.foregroundOnly === true ? { foregroundOnly: true } : {}),
        ...(options?.runningWorkSinceMs !== undefined && options.expectedIncarnationId
          ? { runningWorkSinceMs: options.runningWorkSinceMs }
          : {}),
        // Additive: an older daemon ignores it and pays for the full capture.
        ...(options?.steadyState === true ? { steadyState: true } : {}),
        ...(options?.jobMembershipOnly === true ? { jobMembershipOnly: true } : {}),
        ...(options?.ignoreDetached === true ? { ignoreDetached: true } : {})
      },
      options?.runningWorkSinceMs === undefined ? undefined : 1_500,
      options?.signal
    )
    // Surviving pre-fix v67 Windows daemons can still report live shells as idle; fail closed client-side too.
    if (
      process.platform === 'win32' &&
      options?.runningWorkSinceMs !== undefined &&
      inspection.runningWork === 'idle' &&
      inspection.foregroundProcessEvidence?.verdict !== 'exited'
    ) {
      return { ...inspection, runningWork: 'unverifiable' }
    }
    return inspection
  }

  async getForegroundProcess(id: string): Promise<string | null> {
    if (this.protocolVersion < GET_FOREGROUND_PROCESS_PROTOCOL_VERSION) {
      return null
    }
    try {
      const result = await this.client.request<{ foregroundProcess: string | null }>(
        'getForegroundProcess',
        { sessionId: id }
      )
      return result.foregroundProcess
    } catch {
      return null
    }
  }

  async confirmForegroundProcess(id: string): Promise<string | null> {
    try {
      const result = await this.client.request<{ foregroundProcess: string | null }>(
        'confirmForegroundProcess',
        { sessionId: id }
      )
      return result.foregroundProcess
    } catch {
      return null
    }
  }

  setLaunchNote(id: string, change: DaemonLaunchNoteChange): void {
    // Why fire and forget: an older daemon rejects the request and keeps no note, so restore declines.
    void this.client.request('setLaunchNote', { sessionId: id, change }).catch(() => undefined)
  }

  async confirmShellForeground(id: string): Promise<boolean> {
    try {
      const result = await this.client.request<{ confirmed: boolean }>('confirmShellForeground', {
        sessionId: id
      })
      return result.confirmed === true
    } catch {
      return false
    }
  }

  async serialize(ids: string[]): Promise<string> {
    const sessions: Record<string, { initialCwd?: string }> = {}
    for (const id of ids) {
      sessions[id] = { initialCwd: this.initialCwds.get(id) }
    }
    return JSON.stringify(sessions)
  }

  async revive(_state: string): Promise<void> {}

  /** Include priorWorktreeIds in validWorktreeIds: renamed worktrees retain session IDs containing their old paths. */
  async reconcileOnStartup(validWorktreeIds: Set<string>): Promise<{
    alive: string[]
    killed: string[]
  }> {
    await this.ensureConnected()
    const result = await this.client.request<ListSessionsResult>('listSessions', undefined)

    const alive: string[] = []
    const killed: string[] = []

    for (const session of result.sessions) {
      if (!session.isAlive) {
        continue
      }
      const { sessionId } = session
      // Unminted IDs cannot establish workspace membership and are treated as orphans.
      const { worktreeId } = parsePtySessionId(sessionId)

      // A teammate's own workspace's terminal lives while the Home it runs in does.
      if (worktreeId === null || !validWorktreeIds.has(physicalWorkspaceOf(worktreeId))) {
        try {
          await this.client.request('kill', { sessionId })
        } catch {
          /* Orphan cleanup is best-effort. */
        }
        killed.push(sessionId)
      } else {
        alive.push(sessionId)
        await loadHeadlessEmulator()
        this.activeSessionIds.add(sessionId)
        await this.withHistorySpawnLock(sessionId, () => this.adoptLiveSession(session)).catch(
          (err) => console.warn('[history] live-session reconciliation failed:', sessionId, err)
        )
      }
    }

    return { alive, killed }
  }

  /** Recover daemon-only ownership and WSL pane keys before Sleep checkpoints a reopened session. */
  protected async adoptListedSessionForSleep(
    sessionId: string,
    deadlineMs?: number
  ): Promise<ColdRestoreDetection | undefined> {
    // Keep seed-failed sessions suspended so a fresh screen cannot overwrite their restore history.
    const needsAdoption =
      !!this.historyManager &&
      !this.historyManager.hasWriter(sessionId) &&
      !this.activeSessionIds.has(sessionId)
    const needsPaneKey =
      process.platform === 'win32' &&
      !needsAdoption &&
      !this.wslPaneKeysBySessionId.has(sessionId) &&
      this.wslDistrosBySessionId.get(sessionId) !== undefined
    if (!needsAdoption && !needsPaneKey) {
      return
    }
    const listing = this.client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      remainingDaemonRequestTimeoutMs(deadlineMs)
    )
    const result = await (needsAdoption ? listing : listing.catch(() => null))
    const session = result?.sessions.find((entry) => entry.sessionId === sessionId && entry.isAlive)
    if (session && needsAdoption) {
      const recovery = await this.adoptLiveSession(session, resolveDaemonSessionScrollbackRows())
      if (recovery?.status === 'restored' && recovery.matchesLive) {
        // Taking pending output here would lose it on a failed verification.
        const { snapshot } = await this.client.request<GetSnapshotResult>(
          'getSnapshot',
          { sessionId, includePendingOutputSeq: true },
          remainingDaemonRequestTimeoutMs(deadlineMs)
        )
        if (recovery.matchesLive(snapshot)) {
          return recovery
        }
      }
      // An exit during reconciliation may have closed the writer.
      if (!this.historyManager?.hasWriter(sessionId)) {
        throw new Error(`Cannot checkpoint terminal before Sleep: ${sessionId}`)
      }
      this.activeSessionIds.add(sessionId)
    } else if (session?.wslDistro && session.paneKey) {
      this.wslPaneKeysBySessionId.set(sessionId, session.paneKey)
    }
    return undefined
  }

  private async adoptLiveSession(
    session: SessionInfo,
    liveScrollbackRows?: number
  ): Promise<ColdRestoreDetection | undefined> {
    const { sessionId } = session
    // Sleep reads a WSL shell's folder by what only the daemon still knows about the pane.
    if (session.wslDistro) {
      this.wslDistrosBySessionId.set(sessionId, session.wslDistro)
      if (session.paneKey) {
        this.wslPaneKeysBySessionId.set(sessionId, session.paneKey)
      }
    }
    const historyManager = this.historyManager
    const historyReader = this.historyReader
    if (!historyManager || !historyReader || historyManager.hasWriter(sessionId)) {
      return
    }
    const probe = await historyReader.probeRestorableHistoryAsync(sessionId)
    if (probe.status === 'unreadable') {
      return
    }
    if (probe.status === 'none') {
      await historyManager.openSession(sessionId, {
        cwd: session.cwd ?? '',
        cols: session.cols,
        rows: session.rows
      })
    } else {
      const recoveryFreeze = await historyManager.freezeForRecovery(sessionId)
      try {
        const detection = await historyReader.detectColdRestoreState(sessionId, {
          wslDistro: session.wslDistro ?? undefined,
          liveScrollbackRows
        })
        if (
          detection.status === 'unreadable' ||
          (detection.status === 'restored' && detection.hasUnreadableRecovery)
        ) {
          historyManager.suspendSession(sessionId, recoveryFreeze)
          return detection
        }
        // Even a header-only log can need replay once the daemon drains new output.
        if (detection.status === 'restored') {
          await loadHeadlessEmulator()
        }
        historyManager.reopenSession(sessionId, recoveryFreeze)
      } finally {
        historyManager.abandonRecoveryFreeze(recoveryFreeze)
      }
    }
    if (historyManager.hasWriter(sessionId)) {
      this.sessionsNeedingFullCheckpoint.add(sessionId)
      this.sessionsNeedingContinuityCheckpoint.add(sessionId)
      this.lastFullCheckpointAt.delete(sessionId)
      this.markSessionDirty(sessionId)
    }
    return undefined
  }
}
