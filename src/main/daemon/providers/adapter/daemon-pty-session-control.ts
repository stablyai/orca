import {
  coldRestorePayloadFromInfo,
  type ColdRestorePayload
} from '../../history/restoration/cold-restore-payload-cache'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { FinalCheckpointWaitExpiredError } from './daemon-pty-lifecycle-errors'
import { stopAttachedDaemonSession } from './daemon-attached-graceful-stop'
import { DaemonPtySessionAccess } from './daemon-pty-session-access'
import { isPtyFencedTerminationOutcome } from '../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import { GRACEFUL_FENCED_TERMINATION_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { supportsDaemonFencedTermination } from '../../protocol/daemon-fenced-kill-request'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { remainingDaemonRequestTimeoutMs } from '../../launch/daemon-request-deadline'
import { readDaemonLiveSleepCwd } from './daemon-live-sleep-cwd'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import { normalizeWslColdRestoreCwd } from '../wsl/wsl-cold-restore-cwd'
import { logSleepFolderRead, readDaemonWslSleepCwdWithFacts } from '../wsl/daemon-wsl-sleep-cwd'
import * as unlistedSession from '../routing/daemon-unlisted-session'
import {
  SessionNotFoundError,
  TerminalSessionOwnerUnverifiedError
} from '../../protocol/daemon-errors'
import { resolveSafePtyDefaultCwd } from '../../../providers/working-directory/default-cwd'

export { LIVENESS_PROBE_TIMEOUT_MS } from './daemon-pty-session-access'

const MAX_TOMBSTONES = 1000

export abstract class DaemonPtySessionControl extends DaemonPtySessionAccess {
  protected abstract adoptListedSessionForSleep(
    sessionId: string,
    deadlineMs?: number
  ): Promise<void>

  /** The daemons that share this history dir and can answer for it; a router widens this. */
  private listingDaemons: () => readonly unlistedSession.SessionListingDaemon[] = () => [this]

  shareSessionListingWith(daemons: () => readonly unlistedSession.SessionListingDaemon[]): void {
    this.listingDaemons = daemons
  }

  supportsGracefulFencedShutdown(): boolean {
    return this.protocolVersion >= GRACEFUL_FENCED_TERMINATION_PROTOCOL_VERSION
  }

  async shutdown(id: string, opts: Parameters<IPtyProvider['shutdown']>[1]): Promise<void> {
    const expected = opts.expectedIncarnationId
    if (
      expected !== undefined &&
      (!expected || !supportsDaemonFencedTermination(this.protocolVersion))
    ) {
      throw new TerminalSessionOwnerUnverifiedError(id)
    }
    if (expected && !opts.immediate && !this.supportsGracefulFencedShutdown()) {
      const generation = this.client.getAuthenticatedConnectionGeneration()
      const validate = () => {
        opts.validateOwner?.()
        if (
          !opts.allowAttachedGracefulShutdown ||
          !opts.validateOwner ||
          generation === null ||
          opts.keepHistory ||
          this.disconnectOnlyPromise ||
          this.pendingSpawnOperationsBySessionId.has(id) ||
          this.pendingClaimSpawnOperations.size ||
          this.sessionsAwaitingDaemonRecovery.has(id) ||
          !this.hasPty(id) ||
          this.getPtyRoute(id)?.incarnationId !== expected ||
          this.client.getAuthenticatedConnectionGeneration() !== generation ||
          (opts.deadlineMs !== undefined && Date.now() >= opts.deadlineMs)
        ) {
          throw new TerminalSessionOwnerUnverifiedError(id)
        }
      }
      validate()
      return this.withHistorySpawnLock(id, async () => {
        await stopAttachedDaemonSession(this.client, id, expected, validate, opts.deadlineMs)
        opts.onExitConfirmed?.()
        const live = this.ptyInventory.currentIncarnation(id)
        if (live && live !== expected) {
          throw new TerminalSessionOwnerUnverifiedError(id)
        }
        await this.completeShutdownWithHistoryLock(id, opts)
      })
    }
    if (opts.keepHistory && this.disconnectOnlyPromise) {
      throw new Error('Cannot keep history after daemon disconnect has started')
    }
    if (!opts.keepHistory) {
      await this.withHistorySpawnLock(id, () => this.shutdownWithHistoryLock(id, opts))
      return
    }
    const shutdown = Promise.resolve().then(async () => {
      // Outside the spawn lock, which adopting the session's history takes itself.
      await this.ensureConnected(opts.deadlineMs)
      // An import failure must leave the PTY and its pending output untouched.
      await loadHeadlessEmulator()
      await this.adoptListedSessionForSleep(id, opts.deadlineMs).catch(() => {})
      await this.withHistorySpawnLock(id, () => this.shutdownWithHistoryLock(id, opts))
    })
    this.keepHistoryShutdowns.add(shutdown)
    try {
      await shutdown
    } finally {
      this.keepHistoryShutdowns.delete(shutdown)
    }
  }

  protected async shutdownWithHistoryLock(
    id: string,
    opts: Parameters<IPtyProvider['shutdown']>[1]
  ): Promise<void> {
    const expected = opts.expectedIncarnationId
    const assertOwner = () => {
      const current = this.ptyInventory.currentIncarnation(id)
      if (expected && current && current !== expected) {
        throw new TerminalSessionOwnerUnverifiedError(id)
      }
    }
    // Connect lazily, sharing one deadline with checkpoint waits and kill; durable writes themselves remain unbounded.
    await this.ensureConnected(opts.deadlineMs)
    opts.validateOwner?.()
    assertOwner()
    // Sleep may precede the first periodic checkpoint; persist the screen before killing.
    if (opts.keepHistory) {
      const sleepWslDistro = this.wslDistrosBySessionId.get(id)
      const sleepPaneKey = this.wslPaneKeysBySessionId.get(id)
      const live = this.activeSessionIds.has(id)
      const startedAt = Date.now()
      const read =
        sleepWslDistro && sleepPaneKey
          ? // A live pane's own wsl.exe keeps its distro running.
            await readDaemonWslSleepCwdWithFacts(
              { paneKey: sleepPaneKey, wslDistro: sleepWslDistro, live },
              opts.deadlineMs
            )
          : { cwd: live ? await readDaemonLiveSleepCwd(this.client, id, opts.deadlineMs) : null }
      const sleepCwd = read.cwd
      // Device runs need to see why a WSL pane woke at its spawn folder (awin 5e).
      const sleepFolder = {
        wslDistro: sleepWslDistro,
        paneKey: sleepPaneKey,
        live,
        elapsedMs: Date.now() - startedAt
      }
      logSleepFolderRead(id, read, sleepFolder)
      const committed = await this.runExclusiveCheckpoint(
        async () => {
          // Set inside: a caller past its deadline leaves this checkpoint running without it.
          if (sleepCwd) {
            this.probedShellCwds.set(id, sleepCwd)
          }
          try {
            await this.checkpointSessions([id], { final: true, teardown: true })
          } finally {
            this.probedShellCwds.delete(id)
          }
        },
        { callerDeadlineMs: opts.deadlineMs }
      )
      // Caller timeout leaves the checkpoint running; preserve the live PTY until recovery data is verified.
      if (!committed) {
        throw new FinalCheckpointWaitExpiredError(id)
      }
      const wslDistro = this.wslDistrosBySessionId.get(id)
      const detection = await this.historyReader?.detectColdRestoreState(id, { wslDistro })
      const detected = detection?.status === 'restored' ? detection.restoreInfo : null
      const restoreInfo = detected
        ? {
            ...detected,
            cwd:
              normalizeWslColdRestoreCwd({
                recoveredCwd: detected.cwd,
                requestedCwd: this.initialCwds.get(id) ?? resolveSafePtyDefaultCwd(),
                wslDistro
              }) ?? ''
          }
        : null
      const coldRestore = restoreInfo ? this.buildColdRestorePayload(restoreInfo) : null
      if (coldRestore) {
        this.coldRestoreCache.set(id, coldRestore)
        if (this.coldRestoreCache.has(id)) {
          this.sleepRestoreSessionIds.add(id)
        }
        // Intentional sleep keeps the final checkpoint authoritative; physical exit must not mark history clean.
        this.historyManager?.suspendSession(id)
      } else if (
        detection?.status === 'unreadable' ||
        (detection?.status === 'restored' && detection.hasUnreadableRecovery)
      ) {
        this.historyManager?.suspendSession(id)
      }
    }
    try {
      opts.validateOwner?.()
      assertOwner()
      if (opts.deadlineMs !== undefined && Date.now() >= opts.deadlineMs) {
        throw new TerminalSessionOwnerUnverifiedError(id)
      }
      const result = await this.client.request<unknown>(
        'kill',
        {
          sessionId: id,
          immediate: opts.immediate ?? false,
          ...(expected ? { expectedIncarnationId: expected } : {})
        },
        remainingDaemonRequestTimeoutMs(opts.deadlineMs)
      )
      if (expected) {
        if (!isPtyFencedTerminationOutcome(result) || result.outcome === 'refused') {
          throw new TerminalSessionOwnerUnverifiedError(id)
        }
        opts.onExitConfirmed?.()
      }
    } catch (error) {
      // Gone is known for a session this adapter lost, or (after a relaunch forgot that) one whose
      // history is unended and that no daemon sharing the history dir may still run.
      if (
        opts.keepHistory ||
        !(error instanceof SessionNotFoundError) ||
        !(
          this.hostLossSessionIds.has(id) ||
          (await unlistedSession.isUnlistedLostSession(
            id,
            this.historyReader,
            this.runtimeDir,
            this.listingDaemons()
          ))
        )
      ) {
        throw error
      }
    }
    assertOwner()
    await this.completeShutdownWithHistoryLock(id, opts)
  }

  /** Complete an explicit close without issuing another kill; the caller holds the spawn/history lock. */
  protected async completeShutdownWithHistoryLock(
    id: string,
    opts: { keepHistory?: boolean }
  ): Promise<void> {
    this.ptyInventory.retire(id, this.ptyInventory.currentIncarnation(id))
    this.activeSessionIds.delete(id)
    this.hostLossSessionIds.delete(id)
    this.clearSessionAwaitingDaemonRecovery(id)
    this.dirtySessionVersions.delete(id)
    if (!opts.keepHistory) {
      this.coldRestoreCache.delete(id)
      this.sleepRestoreSessionIds.delete(id)
    }
    // Explicit close takes no final checkpoint, so clear its pending full-checkpoint state here.
    this.sessionsNeedingFullCheckpoint.delete(id)
    this.sessionsNeedingLiveCheckpoint.delete(id)
    this.sessionsNeedingContinuityCheckpoint.delete(id)
    this.overlayDeadlineWarnedSessionIds.delete(id)
    this.periodicDeadlineWarnedSessionIds.delete(id)
    this.nonFinalAdmissionDeniedSessionIds.delete(id)
    this.lastFullCheckpointAt.delete(id)
    this.stopCheckpointTimerIfIdle()
    this.initialCwds.delete(id)
    this.wslDistrosBySessionId.delete(id)
    this.wslPaneKeysBySessionId.delete(id)
    // Explicit close removes history; sleep preserves it for wake-time recovery.
    if (this.historyManager && !opts.keepHistory) {
      await this.historyManager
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

  ackColdRestore(sessionId: string): void {
    this.coldRestoreCache.delete(sessionId)
    this.sleepRestoreSessionIds.delete(sessionId)
  }

  clearTombstone(sessionId: string): void {
    this.killedSessionTombstones.delete(sessionId)
  }

  protected buildColdRestorePayload(restoreInfo: ColdRestoreInfo): ColdRestorePayload | null {
    return coldRestorePayloadFromInfo(restoreInfo)
  }
}
