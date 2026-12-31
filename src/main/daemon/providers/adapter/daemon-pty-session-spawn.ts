import type {
  HistoryRecoveryContext,
  PendingDaemonSpawnOperation
} from './daemon-pty-adapter-options'
import { reportDaemonPtyCwdVerdict } from '../../observability/daemon-adoption-telemetry-event'
import { observeDaemonRustPtyHostLaunch } from '../../observability/daemon-rust-pty-host-telemetry-event'
import {
  STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION,
  AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import type { DaemonPtyColdRestores } from './daemon-pty-cold-restores'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtyHistoryLocks } from './daemon-pty-history-locks'
import { isolatesHistory, withHistoryIsolation } from './daemon-pty-history-isolation'
import type { DaemonPtyIdleReplacement } from './daemon-pty-idle-replacement'
import type { DaemonPtyIdleRetirement } from './daemon-pty-idle-retirement'
import type { DaemonPtySessionShutdown } from './daemon-pty-session-shutdown'
import { TerminalKilledError } from './daemon-pty-lifecycle-errors'
import type { DaemonPtyPendingSpawns } from './daemon-pty-pending-spawns'
import type { DaemonPtyProducers } from './daemon-pty-producers'
import type { DaemonPtySessionProbes } from './daemon-pty-session-probes'
import type { DaemonPtySpawnContext, DaemonPtySpawnRequest } from './daemon-pty-spawn-request'
import type { DaemonPtySpawnResult } from './daemon-pty-spawn-result'
import type {
  ColdRestoreDetection,
  ColdRestoreInfo
} from '../../history/restoration/terminal-history-cold-restore-info'
import type { HistoryReader } from '../../history/restoration/history-reader'
import type { HistoryManager } from '../../history/storage/history-manager'
import { mintPtySessionId } from '../../sessions/pty-session-id'
import { resolveDaemonPtyStartupBarrier } from './daemon-pty-startup-barrier-request'
import {
  resolveHistorySeedSegments,
  sleptScreenSeedSegments
} from '../../history/seed-transfer/terminal-history-seed-segments'
import { normalizeWslColdRestoreCwd } from '../wsl/wsl-cold-restore-cwd'
import { resolveWslSessionContext } from '../../pty-subprocess/wsl-session-context'
import { resolveSafePtyDefaultCwd } from '../../../providers/working-directory/default-cwd'
import { resolveColdRestoreStartupCwd } from './cold-restore-startup-cwd'
import { resolveUnixShellPath } from '../../../providers/local-pty/local-pty-executable-spawn'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { holdPassiveRestoreOfStoppedWslDistro } from '../wsl/daemon-wsl-passive-restore-hold'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { canContinueCutLog } from './daemon-cut-log-continuation'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { DaemonClient } from '../../transport/client/daemon-client'

type SessionSpawnParts = {
  client: Pick<DaemonClient, 'protocolVersion' | 'getDaemonIdentity'>
  pidPath: string | null
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  retirement: Pick<DaemonPtyIdleRetirement, 'isIdleRetirementAdmissionClosed'>
  coldRestores: Pick<DaemonPtyColdRestores, 'sleptScreen'>
  shutdowns: Pick<DaemonPtySessionShutdown, 'wasKilled'>
  ensureConnected: () => Promise<void>
  respawn: Pick<DaemonPtyDaemonRespawn, 'withDaemonRetry'>
  replacement: Pick<
    DaemonPtyIdleReplacement,
    | 'replaceUnhealthyMacResolverDaemonBeforeNewPty'
    | 'replaceStaleBundleDaemonBeforeNewPty'
    | 'replaceSeveredMacTccDaemonBeforeNewPty'
  >
  locks: DaemonPtyHistoryLocks
  pendingSpawns: Pick<DaemonPtyPendingSpawns, 'open' | 'close'>
  producers: Pick<DaemonPtyProducers, 'canDelegateBackground' | 'setBackgrounded'>
  probes: Pick<DaemonPtySessionProbes, 'canGetSize' | 'getAppliedSize' | 'readAppliedSize'>
  requests: Pick<DaemonPtySpawnRequest, 'createOrAttachSpawn'>
  results: Pick<DaemonPtySpawnResult, 'finishSpawn'>
}

/** Files can be locked, damaged or gone at a second look; what the first one read must then stay. */
function isAtLeastAsComplete(second: ColdRestoreDetection, first: ColdRestoreDetection): boolean {
  return (
    second.status === 'restored' &&
    !second.couldNotRead &&
    (first.status !== 'restored' || !second.hasUnreadableRecovery || second.isOnlyCutShort === true)
  )
}

/** Spawns or attaches a session, reading what history can restore before the daemon is asked. */
export class DaemonPtySessionSpawn {
  constructor(private readonly parts: SessionSpawnParts) {}

  // Checked again in doSpawn: retirement can close admission while spawn awaits.
  private assertSpawnAdmission(): void {
    if (this.parts.retirement.isIdleRetirementAdmissionClosed()) {
      throw new Error('Terminal daemon is decommissioning')
    }
  }

  async spawn(opts: PtySpawnOptions): Promise<PtySpawnResult> {
    this.assertSpawnAdmission()
    const sessionId = opts.sessionId ?? mintPtySessionId(opts.worktreeId)
    const operation = this.parts.pendingSpawns.open(sessionId, Boolean(opts.agentSessionEnsure))
    const historyRecovery: HistoryRecoveryContext = {
      freeze: null,
      unreadableSessionId: null,
      damaged: false,
      identityChanged: false
    }
    try {
      return await this.parts.locks.run(sessionId, () =>
        this.parts.respawn.withDaemonRetry(() =>
          this.doSpawn({ ...opts, sessionId }, operation, historyRecovery, !opts.sessionId)
        )
      )
    } finally {
      if (historyRecovery.freeze) {
        this.parts.historyManager?.abandonRecoveryFreeze(historyRecovery.freeze)
      }
      this.parts.pendingSpawns.close(sessionId, operation)
    }
  }

  async attach(id: string): Promise<PtySpawnResult> {
    await this.parts.ensureConnected()
    if (!this.parts.producers.canDelegateBackground) {
      this.parts.producers.setBackgrounded(id, false)
    }

    // Attach at the proven live size; default geometry could resize an agent TUI or accidentally create a shell.
    // Preserve transport errors: treating lost contact as absence could duplicate or retire a live owner.
    const size = await this.parts.probes.readAppliedSize(id, 'preserve')
    if (!size) {
      throw new SessionNotFoundError(id)
    }
    const result = await this.spawn({
      sessionId: id,
      cols: size.cols,
      rows: size.rows,
      attachOnly: true
    })
    if (result.exitedBeforeSpawnReply) {
      throw new SessionNotFoundError(id)
    }
    // A restarted runtime has never seen the surviving session's screen or title.
    return result
  }

  private async doSpawn(
    opts: PtySpawnOptions,
    operation: PendingDaemonSpawnOperation,
    historyRecovery: HistoryRecoveryContext,
    minted = false
  ): Promise<PtySpawnResult> {
    this.assertSpawnAdmission()
    if (
      opts.agentSessionEnsure &&
      this.parts.client.protocolVersion < AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION
    ) {
      throw new Error('agent_session_claim_unavailable')
    }
    const requestedSessionId = opts.sessionId!
    // Surviving v30 daemons can accidentally create on attach; reject that result before publishing.
    const attachOnly = opts.attachOnly === true
    const emulateLegacyAttachOnly =
      attachOnly &&
      this.parts.client.protocolVersion < STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
    let sessionId = requestedSessionId
    let wslDistro = resolveWslSessionContext({
      cwd: opts.cwd,
      sessionId,
      shellOverride: opts.shellOverride,
      terminalWindowsWslDistro: opts.terminalWindowsWslDistro
    })?.distro
    let activeSpawnContext: DaemonPtySpawnContext | null = null
    const freezeHistory = async (): Promise<void> => {
      if (!this.parts.historyManager) {
        return
      }
      const recoverySessionId = activeSpawnContext?.sessionId ?? sessionId
      if (historyRecovery.freeze?.sessionId === recoverySessionId) {
        return
      }
      if (historyRecovery.freeze) {
        this.parts.historyManager.abandonRecoveryFreeze(historyRecovery.freeze)
      }
      historyRecovery.freeze = await this.parts.historyManager.freezeForRecovery(recoverySessionId)
      historyRecovery.unreadableSessionId = null
    }
    const detectColdRestore = async (options?: {
      ignoreCleanEnd?: boolean
      isRunning?: boolean
    }): Promise<ColdRestoreInfo | null> => {
      const reader = this.parts.historyReader
      if (!reader) {
        return null
      }
      await freezeHistory()
      const recoverySessionId = activeSpawnContext?.sessionId ?? sessionId
      const recoveryWslDistro = activeSpawnContext?.wslDistro ?? wslDistro
      const detect = () =>
        reader.detectColdRestoreState(recoverySessionId, {
          ...options,
          wslDistro: recoveryWslDistro
        })
      let detection = await detect()
      if ('couldNotRead' in detection) {
        await reader.waitForLockedFiles(recoverySessionId)
        const { freeze } = historyRecovery
        const acceptFolder = freeze ? this.parts.historyManager?.lookAgain(freeze) : () => {}
        const secondLook = await detect().catch(() => detection)
        // Folder and files of one look belong together, or another Orca's newer lines are set aside.
        if (acceptFolder && isAtLeastAsComplete(secondLook, detection)) {
          acceptFolder()
          detection = secondLook
        }
      }
      if (detection.status === 'unreadable') {
        historyRecovery.unreadableSessionId = detection.sessionId
        historyRecovery.damaged = !detection.couldNotRead
        return null
      }
      const restoreInfo = detection.status === 'restored' ? detection.restoreInfo : null
      const continuesCutLog =
        options?.isRunning === true &&
        canContinueCutLog(detection, this.parts.client.protocolVersion)
      if (detection.status === 'restored' && detection.hasUnreadableRecovery && !continuesCutLog) {
        historyRecovery.unreadableSessionId = detection.sessionId
        historyRecovery.damaged = !detection.couldNotRead
      }
      if (!restoreInfo) {
        return null
      }
      const requestedCwd = opts.cwd ?? resolveSafePtyDefaultCwd()
      const recoveredCwd = normalizeWslColdRestoreCwd({
        recoveredCwd: restoreInfo.cwd,
        requestedCwd,
        wslDistro: recoveryWslDistro
      })
      return {
        ...restoreInfo,
        cwd: await resolveColdRestoreStartupCwd({
          recoveredCwd,
          requestedCwd,
          command: opts.command
        })
      }
    }

    if (this.parts.shutdowns.wasKilled(sessionId)) {
      throw new TerminalKilledError(sessionId)
    }
    await holdPassiveRestoreOfStoppedWslDistro(opts, wslDistro)

    if (opts.isNewSession) {
      await this.parts.replacement.replaceUnhealthyMacResolverDaemonBeforeNewPty()
      await this.parts.replacement.replaceStaleBundleDaemonBeforeNewPty()
      await this.parts.replacement.replaceSeveredMacTccDaemonBeforeNewPty()
    }

    await Promise.all([this.parts.ensureConnected(), loadHeadlessEmulator()])
    // Clear stale background state before attach when the preserved daemon cannot safely thin or retract 2031 facts.
    if (!this.parts.producers.canDelegateBackground) {
      this.parts.producers.setBackgrounded(sessionId, false)
    }

    // Recover cwd and geometry before spawning; live snapshots supersede costly disk replay.
    let restoreInfo: ColdRestoreInfo | null = null
    let runningShellHistory: ColdRestoreInfo | null = null
    let restoreSkippedForLiveSession = false
    const historyProbe = opts.attachOnly
      ? undefined
      : await this.parts.historyReader?.probeRestorableHistoryAsync(sessionId)
    const hasRestorableHistory = historyProbe !== undefined && historyProbe.status !== 'none'
    const mayReattach = !minted && opts.isNewSession !== true && isolatesHistory(opts, wslDistro)
    // Daemons without getSize only get panes whose shell still runs; listing every session per pane is slow.
    const isRunning =
      hasRestorableHistory || (mayReattach && this.parts.probes.canGetSize)
        ? (await this.parts.probes.getAppliedSize(sessionId)) !== null
        : mayReattach
    if (hasRestorableHistory) {
      if (isRunning) {
        restoreSkippedForLiveSession = true
        if (this.parts.historyManager && !this.parts.historyManager.hasWriter(sessionId)) {
          runningShellHistory = await detectColdRestore({ isRunning: true })
        }
      } else {
        restoreInfo = await detectColdRestore()
      }
    }
    const contextFor = (running: boolean): DaemonPtySpawnContext => {
      // The files behind it no longer hold the whole screen, so the slept copy is the better seed.
      const sleptScreen =
        !running && historyRecovery.unreadableSessionId === sessionId
          ? this.parts.coldRestores.sleptScreen(sessionId)
          : undefined
      const effectiveCwd = restoreInfo?.cwd ?? opts.cwd
      const effectiveCols = sleptScreen?.cols ?? restoreInfo?.cols ?? opts.cols
      const effectiveRows = sleptScreen?.rows ?? restoreInfo?.rows ?? opts.rows

      // A running shell keeps the history file it started with; only a new one needs the file checks.
      const launchOpts = running ? opts : withHistoryIsolation(opts, wslDistro)
      const barrier = resolveDaemonPtyStartupBarrier(launchOpts, wslDistro, resolveUnixShellPath)
      return {
        opts: barrier.opts,
        minted,
        operation,
        historyRecovery,
        requestedSessionId,
        attachOnly,
        emulateLegacyAttachOnly,
        sessionId,
        wslDistro,
        restoreInfo,
        runningShellHistory,
        restoreSkippedForLiveSession,
        effectiveCwd,
        effectiveCols,
        effectiveRows,
        shellReadySupported: barrier.shellReadySupported,
        shellReadyTimeoutMs: undefined,
        historySeedSegments: sleptScreen
          ? sleptScreenSeedSegments(sleptScreen.scrollback, effectiveRows)
          : resolveHistorySeedSegments(restoreInfo, opts, minted),
        detectColdRestore
      }
    }
    let context = contextFor(isRunning)
    activeSpawnContext = context
    let result: CreateOrAttachResult | null = null
    if (
      restoreSkippedForLiveSession &&
      this.parts.client.protocolVersion >= STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION &&
      // A claim needs its own answer, so its attach only checks; worth it after a pause.
      (!opts.agentSessionEnsure || this.parts.coldRestores.sleptScreen(sessionId))
    ) {
      try {
        // The shell may be ending: creating here would start an empty one, command included.
        const attached = await this.parts.requests.createOrAttachSpawn(
          { ...context, attachOnly: true },
          null
        )
        result = opts.agentSessionEnsure ? null : attached
      } catch (error) {
        if (!(error instanceof SessionNotFoundError)) {
          throw error
        }
        restoreSkippedForLiveSession = false
        restoreInfo = await detectColdRestore({ ignoreCleanEnd: true })
        context = contextFor(false)
        activeSpawnContext = context
      }
    }
    result ??= await this.parts.requests.createOrAttachSpawn(context, context.historySeedSegments)
    observeDaemonRustPtyHostLaunch(this.parts.client.getDaemonIdentity(), result.rustPtyHostLaunch)
    if (result.isNew && !attachOnly) {
      // Not awaited: the app-side read behind it can sit on an unanswered macOS folder prompt.
      void reportDaemonPtyCwdVerdict({
        cwd: context.effectiveCwd,
        cwdReadableByDaemon: result.cwdReadableByDaemon,
        pidPath: this.parts.pidPath,
        daemonIdentity: this.parts.client.getDaemonIdentity()
      })
    }
    return this.parts.results.finishSpawn(context, result)
  }
}
