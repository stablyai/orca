import {
  isPtyFencedTerminationOutcome,
  type PtyFencedTerminationRequest,
  type PtyFencedTerminationOutcome
} from '#shared/terminal/pty/lifecycle/pty-fenced-termination'
import { coldRestorePayloadFromInfo } from '../../history/restoration/cold-restore-payload-cache'
import type { HistoryReader } from '../../history/restoration/history-reader'
import type { HistoryManager } from '../../history/storage/history-manager'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import type { DaemonPtyCheckpointPersistence } from '../checkpointing/daemon-pty-checkpoint-persistence'
import type { DaemonPtyCheckpointScheduler } from '../checkpointing/daemon-pty-checkpoint-scheduler'
import type { DaemonPtyColdRestores } from './daemon-pty-cold-restores'
import type { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import type { DaemonPtyHistoryLocks } from './daemon-pty-history-locks'
import type { DaemonPtyLiveSessionAdoption } from './daemon-pty-live-session-adoption'
import {
  FinalCheckpointNotWrittenError,
  FinalCheckpointWaitExpiredError
} from './daemon-pty-lifecycle-errors'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import { remainingDaemonRequestTimeoutMs } from '../../launch/daemon-request-deadline'
import { readDaemonLiveSleepCwd } from './daemon-live-sleep-cwd'
import { normalizeWslColdRestoreCwd } from '../wsl/wsl-cold-restore-cwd'
import { logSleepFolderRead, readDaemonWslSleepCwdWithFacts } from '../wsl/daemon-wsl-sleep-cwd'
import * as unlistedSession from '../routing/daemon-unlisted-session'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import { daemonFencedKillPayload } from '../../protocol/daemon-fenced-kill-request'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { resolveSafePtyDefaultCwd } from '../../../providers/working-directory/default-cwd'

import type { CodexExitWait } from '../../protocol/daemon-rpc-contract'
import { IMMEDIATE_KILL_REPLY_BUDGET_MS } from '../../sessions/immediate-kill-reply-budget'

type ShutdownOptions = {
  immediate?: boolean
  keepHistory?: boolean
  deadlineMs?: number
  codexExitWait?: CodexExitWait
}
const MAX_TOMBSTONES = 1000

type SessionShutdownParts = {
  client: Pick<DaemonClient, 'protocolVersion' | 'request'>
  runtimeDir: string | null
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  sessions: DaemonPtySessions
  locks: DaemonPtyHistoryLocks
  scheduler: Pick<
    DaemonPtyCheckpointScheduler,
    'checkpointSessions' | 'forget' | 'runExclusiveCheckpoint'
  >
  checkpoints: Pick<DaemonPtyCheckpointPersistence, 'probedShellCwds'>
  coldRestores: Pick<DaemonPtyColdRestores, 'forget' | 'keepForWake'>
  focusTracker: Pick<DaemonPtyFocusTracker, 'forget'>
  recovery: Pick<DaemonPtyDaemonRecovery, 'clearSessionAwaitingRecovery'>
  adoption: Pick<DaemonPtyLiveSessionAdoption, 'adoptListedSessionForSleep'>
  ensureConnected: (deadlineMs?: number) => Promise<void>
  isDisconnecting: () => boolean
}

/** Ends sessions on request: closed for good, or put to sleep with their screen saved first. */
export class DaemonPtySessionShutdown {
  private readonly keepHistoryShutdowns = new Set<Promise<void>>()
  private readonly killedSessionTombstones = new Map<string, number>()

  constructor(
    private readonly parts: SessionShutdownParts,
    /** The daemons that share this history dir and can answer for it; a router widens this. */
    private listingDaemons: () => readonly unlistedSession.SessionListingDaemon[]
  ) {}

  /** Sleeps still saving their screen; the daemon connection must outlive them. */
  get inFlightSleeps(): Promise<void>[] {
    return [...this.keepHistoryShutdowns]
  }

  wasKilled(sessionId: string): boolean {
    return this.killedSessionTombstones.has(sessionId)
  }

  clearTombstone(sessionId: string): void {
    this.killedSessionTombstones.delete(sessionId)
  }

  shareSessionListingWith(daemons: () => readonly unlistedSession.SessionListingDaemon[]): void {
    this.listingDaemons = daemons
  }

  async shutdown(id: string, opts: ShutdownOptions): Promise<void> {
    if (opts.keepHistory && this.parts.isDisconnecting()) {
      throw new Error('Cannot keep history after daemon disconnect has started')
    }
    if (!opts.keepHistory) {
      await this.parts.locks.run(id, () => this.shutdownWithHistoryLock(id, opts))
      return
    }
    const shutdown = Promise.resolve().then(async () => {
      // Outside the spawn lock, which adopting the session's history takes itself.
      await this.parts.ensureConnected(opts.deadlineMs)
      // An import failure must leave the PTY and its pending output untouched.
      await loadHeadlessEmulator()
      await this.parts.adoption.adoptListedSessionForSleep(id, opts.deadlineMs).catch(() => {})
      await this.parts.locks.run(id, () => this.shutdownWithHistoryLock(id, opts))
    })
    this.keepHistoryShutdowns.add(shutdown)
    try {
      await shutdown
    } finally {
      this.keepHistoryShutdowns.delete(shutdown)
    }
  }

  private async shutdownWithHistoryLock(id: string, opts: ShutdownOptions): Promise<void> {
    // Connect lazily, sharing one deadline with checkpoint waits and kill; durable writes themselves remain unbounded.
    await this.parts.ensureConnected(opts.deadlineMs)
    // Sleep may precede the first periodic checkpoint; persist the screen before killing.
    if (opts.keepHistory) {
      const sleepWslDistro = this.parts.sessions.wslDistros.get(id)
      const sleepPaneKey = this.parts.sessions.wslPaneKeys.get(id)
      const live = this.parts.sessions.active.has(id)
      const startedAt = Date.now()
      const read =
        sleepWslDistro && sleepPaneKey
          ? // A live pane's own wsl.exe keeps its distro running.
            await readDaemonWslSleepCwdWithFacts(
              { paneKey: sleepPaneKey, wslDistro: sleepWslDistro, live },
              opts.deadlineMs
            )
          : {
              cwd: live
                ? await readDaemonLiveSleepCwd(this.parts.client, id, opts.deadlineMs)
                : null
            }
      const sleepCwd = read.cwd
      // Device runs need to see why a WSL pane woke at its spawn folder (awin 5e).
      const sleepFolder = {
        wslDistro: sleepWslDistro,
        paneKey: sleepPaneKey,
        live,
        elapsedMs: Date.now() - startedAt
      }
      logSleepFolderRead(id, read, sleepFolder)
      const committed = await this.parts.scheduler.runExclusiveCheckpoint(
        async () => {
          // Set inside: a caller past its deadline leaves this checkpoint running without it.
          if (sleepCwd) {
            this.parts.checkpoints.probedShellCwds.set(id, sleepCwd)
          }
          try {
            await this.parts.scheduler.checkpointSessions([id], { final: true, teardown: true })
          } finally {
            this.parts.checkpoints.probedShellCwds.delete(id)
          }
        },
        { callerDeadlineMs: opts.deadlineMs }
      )
      // Caller timeout leaves the checkpoint running; preserve the live PTY until recovery data is verified.
      if (!committed) {
        throw new FinalCheckpointWaitExpiredError(id)
      }
      if (this.parts.historyManager?.hasUnsavedOutput(id)) {
        throw new FinalCheckpointNotWrittenError(id)
      }
      const wslDistro = this.parts.sessions.wslDistros.get(id)
      const detection = await this.parts.historyReader?.detectColdRestoreState(id, { wslDistro })
      const detected = detection?.status === 'restored' ? detection.restoreInfo : null
      const restoreInfo = detected
        ? {
            ...detected,
            cwd:
              normalizeWslColdRestoreCwd({
                recoveredCwd: detected.cwd,
                requestedCwd: this.parts.sessions.initialCwds.get(id) ?? resolveSafePtyDefaultCwd(),
                wslDistro
              }) ?? ''
          }
        : null
      const coldRestore = restoreInfo ? coldRestorePayloadFromInfo(restoreInfo) : null
      if (coldRestore) {
        this.parts.coldRestores.keepForWake(id, coldRestore)
        // Intentional sleep keeps the final checkpoint authoritative; physical exit must not mark history clean.
        this.parts.historyManager?.suspendSession(id)
      } else if (
        detection?.status === 'unreadable' ||
        (detection?.status === 'restored' && detection.hasUnreadableRecovery)
      ) {
        this.parts.historyManager?.suspendSession(id)
      }
    }
    try {
      const wait = opts.codexExitWait
      const deadline =
        wait &&
        Math.min(
          wait.deadline,
          (opts.deadlineMs ?? Infinity) - IMMEDIATE_KILL_REPLY_BUDGET_MS - 2000
        )
      const codexExitWait = wait && deadline !== undefined ? { ...wait, deadline } : undefined
      await this.parts.client.request(
        'kill',
        {
          sessionId: id,
          immediate: opts.immediate ?? false,
          ...(codexExitWait ? { codexExitWait } : {})
        },
        remainingDaemonRequestTimeoutMs(opts.deadlineMs)
      )
    } catch (error) {
      // Gone is known for a session this adapter lost, or (after a relaunch forgot that) one whose
      // history is unended and that no daemon sharing the history dir may still run.
      if (
        opts.keepHistory ||
        !(error instanceof SessionNotFoundError) ||
        !(
          this.parts.sessions.hostLost.has(id) ||
          (await unlistedSession.isUnlistedLostSession(
            id,
            this.parts.historyReader,
            this.parts.runtimeDir,
            this.listingDaemons()
          ))
        )
      ) {
        throw error
      }
    }
    await this.completeShutdownWithHistoryLock(id, opts)
  }

  async killFenced(request: PtyFencedTerminationRequest): Promise<PtyFencedTerminationOutcome> {
    const payload = daemonFencedKillPayload(request, this.parts.client.protocolVersion)
    if (!payload) {
      return { outcome: 'refused', reason: 'unsupported' }
    }
    // Capture the checked identity before waiting on connection or lifecycle locks.
    const { id, expectedIncarnationId } = request
    try {
      return await this.parts.locks.run(id, async () => {
        const incarnationBeforeKill = this.parts.sessions.incarnations.get(id)
        await this.parts.ensureConnected()
        const result = await this.parts.client.request<unknown>('kill', payload)
        if (!isPtyFencedTerminationOutcome(result)) {
          return { outcome: 'refused', reason: 'unverifiable' }
        }
        const currentIncarnationId = this.parts.sessions.incarnations.get(id)
        if (
          (result.outcome === 'ended' || result.outcome === 'already_exited') &&
          (incarnationBeforeKill === undefined ||
            incarnationBeforeKill === expectedIncarnationId) &&
          (currentIncarnationId === undefined || currentIncarnationId === expectedIncarnationId)
        ) {
          // Exit may clear the incarnation first; hold the spawn lock through removal to protect replacement sessions.
          await this.completeShutdownWithHistoryLock(id, {})
        }
        return result
      })
    } catch {
      return { outcome: 'refused', reason: 'unverifiable' }
    }
  }

  /** Complete an explicit close without issuing another kill; the caller holds the spawn/history lock. */
  private async completeShutdownWithHistoryLock(
    id: string,
    opts: { keepHistory?: boolean }
  ): Promise<void> {
    this.parts.sessions.inventory.retire(id, this.parts.sessions.inventory.currentIncarnation(id))
    this.parts.sessions.active.delete(id)
    this.parts.focusTracker.forget(id)
    this.parts.sessions.hostLost.delete(id)
    this.parts.recovery.clearSessionAwaitingRecovery(id)
    if (!opts.keepHistory) {
      this.parts.coldRestores.forget(id)
    }
    // Explicit close takes no final checkpoint, so clear its pending full-checkpoint state here.
    this.parts.scheduler.forget(id)
    this.parts.sessions.initialCwds.delete(id)
    this.parts.sessions.wslDistros.delete(id)
    this.parts.sessions.wslPaneKeys.delete(id)
    // Explicit close removes history; sleep preserves it for wake-time recovery.
    if (this.parts.historyManager && !opts.keepHistory) {
      await this.parts.historyManager
        .removeSession(id)
        .catch((err) => console.warn('[history] removeSession failed:', id, err))
    }

    // Tombstone explicit kills, but allow sleep sessions to reattach on wake.
    if (!opts.keepHistory) {
      this.killedSessionTombstones.delete(id)
      this.killedSessionTombstones.set(id, Date.now())
      if (this.killedSessionTombstones.size > MAX_TOMBSTONES) {
        const oldest = this.killedSessionTombstones.keys().next().value
        if (oldest) {
          this.killedSessionTombstones.delete(oldest)
        }
      }
    }
  }
}
