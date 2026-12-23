import type {
  HistoryRecoveryContext,
  PendingDaemonSpawnOperation
} from './daemon-pty-runtime-state'
import { reportDaemonPtyCwdVerdict } from '../../observability/daemon-adoption-telemetry-event'
import { observeDaemonRustPtyHostLaunch } from '../../observability/daemon-rust-pty-host-telemetry-event'
import {
  STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION,
  AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import { TerminalKilledError } from './daemon-pty-lifecycle-errors'
import { DaemonPtySpawnResult } from './daemon-pty-spawn-result'
import type { DaemonPtySpawnContext } from './daemon-pty-spawn-request'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import { mintPtySessionId } from '../../sessions/pty-session-id'
import { resolveDaemonPtyStartupBarrier } from './daemon-pty-startup-barrier-request'
import { resolveHistorySeedSegments } from '../../history/seed-transfer/terminal-history-seed-segments'

import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import { normalizeWslColdRestoreCwd } from '../wsl/wsl-cold-restore-cwd'
import { resolveWslSessionContext } from '../../pty-subprocess/wsl-session-context'
import { resolveSafePtyDefaultCwd } from '../../../providers/working-directory/default-cwd'
import { probeRecoveredStartupCwdDirectory } from '../../../ipc/pty/host-env/startup-cwd-directory-exists'
import { resolveUnixShellPath } from '../../../providers/local-pty/local-pty-executable-spawn'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import {
  injectHistoryEnv,
  injectWslFishHistoryEnv,
  logHistoryInjection
} from '../../../pty/history/terminal-history'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { holdPassiveRestoreOfStoppedWslDistro } from '../wsl/daemon-wsl-passive-restore-hold'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'

export abstract class DaemonPtySessionSpawn extends DaemonPtySpawnResult {
  // Checked again in doSpawn: retirement can close admission while spawn awaits.
  private assertSpawnAdmission(): void {
    if (this.idleRetirementAdmissionClosed) {
      throw new Error('Terminal daemon is decommissioning')
    }
  }

  async spawn(opts: PtySpawnOptions): Promise<PtySpawnResult> {
    this.assertSpawnAdmission()
    const sessionId = opts.sessionId ?? mintPtySessionId(opts.worktreeId)
    const operation: PendingDaemonSpawnOperation = {
      exitsBySessionId: new Map(),
      ignoredExitIncarnationIds: new Set<string>(),
      ignoreNextExit: false
    }
    const operations = this.pendingSpawnOperationsBySessionId.get(sessionId) ?? new Set()
    operations.add(operation)
    this.pendingSpawnOperationsBySessionId.set(sessionId, operations)
    if (opts.agentSessionEnsure) {
      this.pendingClaimSpawnOperations.add(operation)
    }
    const historyRecovery: HistoryRecoveryContext = {
      freeze: null,
      unreadableSessionId: null,
      identityChanged: false
    }
    try {
      return await this.withHistorySpawnLock(sessionId, () =>
        this.withDaemonRetry(() =>
          this.doSpawn({ ...opts, sessionId }, operation, historyRecovery, !opts.sessionId)
        )
      )
    } finally {
      if (historyRecovery.freeze) {
        this.historyManager?.abandonRecoveryFreeze(historyRecovery.freeze)
      }
      this.pendingClaimSpawnOperations.delete(operation)
      operations.delete(operation)
      if (operations.size === 0) {
        this.pendingSpawnOperationsBySessionId.delete(sessionId)
      }
    }
  }

  protected withHistoryIsolation(opts: PtySpawnOptions): PtySpawnOptions {
    const wslContext = resolveWslSessionContext({
      cwd: opts.cwd,
      sessionId: opts.sessionId,
      shellOverride: opts.shellOverride,
      terminalWindowsWslDistro: opts.terminalWindowsWslDistro
    })
    if (
      opts.attachOnly === true ||
      !opts.worktreeId ||
      opts.historyIsolationEnabled !== true ||
      (process.platform === 'win32' && !wslContext)
    ) {
      return opts
    }
    const env = { ...opts.env }
    const preferredShell = wslContext
      ? 'bash'
      : opts.shellOverride || env.SHELL || process.env.SHELL || '/bin/zsh'
    const shellPath = resolveUnixShellPath(preferredShell)
    const historyArgs = [
      env,
      opts.worktreeId,
      shellPath,
      opts.cwd ?? resolveSafePtyDefaultCwd()
    ] as const
    const result = wslContext
      ? injectHistoryEnv(...historyArgs, { wslDistro: wslContext.distro })
      : injectHistoryEnv(...historyArgs)
    if (wslContext) {
      injectWslFishHistoryEnv(env, opts.worktreeId, wslContext.distro)
      addWslEnvKeys(env, ['HISTFILE', 'fish_history'])
    }
    logHistoryInjection(opts.worktreeId, result)
    return { ...opts, env }
  }

  protected async doSpawn(
    opts: PtySpawnOptions,
    operation: PendingDaemonSpawnOperation,
    historyRecovery: HistoryRecoveryContext,
    minted = false
  ): Promise<PtySpawnResult> {
    this.assertSpawnAdmission()
    if (
      opts.agentSessionEnsure &&
      this.protocolVersion < AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION
    ) {
      throw new Error('agent_session_claim_unavailable')
    }
    const requestedSessionId = opts.sessionId!
    // Surviving v30 daemons can accidentally create on attach; reject that result before publishing.
    const attachOnly = opts.attachOnly === true
    const emulateLegacyAttachOnly =
      attachOnly && this.protocolVersion < STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
    let sessionId = requestedSessionId
    let wslDistro = resolveWslSessionContext({
      cwd: opts.cwd,
      sessionId,
      shellOverride: opts.shellOverride,
      terminalWindowsWslDistro: opts.terminalWindowsWslDistro
    })?.distro
    let activeSpawnContext: DaemonPtySpawnContext | null = null
    const freezeHistory = async (): Promise<void> => {
      if (!this.historyManager) {
        return
      }
      const recoverySessionId = activeSpawnContext?.sessionId ?? sessionId
      if (historyRecovery.freeze?.sessionId === recoverySessionId) {
        return
      }
      if (historyRecovery.freeze) {
        this.historyManager.abandonRecoveryFreeze(historyRecovery.freeze)
      }
      historyRecovery.freeze = await this.historyManager.freezeForRecovery(recoverySessionId)
      historyRecovery.unreadableSessionId = null
    }
    const detectColdRestore = async (options?: {
      ignoreCleanEnd?: boolean
    }): Promise<ColdRestoreInfo | null> => {
      if (!this.historyReader) {
        return null
      }
      await freezeHistory()
      const recoverySessionId = activeSpawnContext?.sessionId ?? sessionId
      const recoveryWslDistro = activeSpawnContext?.wslDistro ?? wslDistro
      const detection = await this.historyReader.detectColdRestoreState(recoverySessionId, {
        ...options,
        wslDistro: recoveryWslDistro
      })
      if (detection.status === 'unreadable') {
        historyRecovery.unreadableSessionId = detection.sessionId
        return null
      }
      const restoreInfo = detection.status === 'restored' ? detection.restoreInfo : null
      if (detection.status === 'restored' && detection.hasUnreadableRecovery) {
        historyRecovery.unreadableSessionId = detection.sessionId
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
      // Keep an unverified recovered cwd; fall back when the folder probe proves it missing.
      return {
        ...restoreInfo,
        // Why one probe for WSL too: a stat over \\wsl.localhost waits for a stopped distro and
        // fails for reasons other than absence, which woke panes blank and at the root.
        cwd:
          recoveredCwd && (await probeRecoveredStartupCwdDirectory(recoveredCwd)) !== false
            ? recoveredCwd
            : requestedCwd
      }
    }

    if (this.killedSessionTombstones.has(sessionId)) {
      throw new TerminalKilledError(sessionId)
    }
    await holdPassiveRestoreOfStoppedWslDistro(opts, wslDistro)

    if (opts.isNewSession) {
      await this.replaceUnhealthyMacResolverDaemonBeforeNewPty()
      await this.replaceStaleBundleDaemonBeforeNewPty()
      await this.replaceSeveredMacTccDaemonBeforeNewPty()
    }

    await Promise.all([this.ensureConnected(), loadHeadlessEmulator()])
    // Clear stale background state before attach when the preserved daemon cannot safely thin or retract 2031 facts.
    if (!this.canDelegateBackgroundToDaemon) {
      this.setPtyBackgrounded(sessionId, false)
    }

    // Recover cwd and geometry before spawning; live snapshots supersede costly disk replay.
    let restoreInfo: ColdRestoreInfo | null = null
    let restoreSkippedForLiveSession = false
    const historyProbe = opts.attachOnly
      ? undefined
      : await this.historyReader?.probeRestorableHistoryAsync(sessionId)
    const hasRestorableHistory = historyProbe !== undefined && historyProbe.status !== 'none'
    const mayReattach =
      !minted && !attachOnly && opts.isNewSession !== true && opts.historyIsolationEnabled === true
    const isRunning =
      (hasRestorableHistory || mayReattach) && (await this.getAppliedSize(sessionId)) !== null
    if (hasRestorableHistory) {
      if (isRunning) {
        restoreSkippedForLiveSession = true
        if (this.historyManager && !this.historyManager.hasWriter(sessionId)) {
          await detectColdRestore()
          restoreInfo = null
        }
      } else {
        restoreInfo = await detectColdRestore()
      }
    }
    let effectiveCwd = restoreInfo?.cwd ?? opts.cwd
    let effectiveCols = restoreInfo?.cols ?? opts.cols
    let effectiveRows = restoreInfo?.rows ?? opts.rows

    // A running shell keeps the history file it started with; only a new one needs the file checks.
    const launchOpts = isRunning ? opts : this.withHistoryIsolation(opts)
    const barrier = resolveDaemonPtyStartupBarrier(launchOpts, wslDistro, resolveUnixShellPath)
    const context: DaemonPtySpawnContext = {
      opts: barrier.opts,
      operation,
      historyRecovery,
      requestedSessionId,
      attachOnly,
      emulateLegacyAttachOnly,
      sessionId,
      wslDistro,
      restoreInfo,
      restoreSkippedForLiveSession,
      effectiveCwd,
      effectiveCols,
      effectiveRows,
      shellReadySupported: barrier.shellReadySupported,
      shellReadyTimeoutMs: undefined,
      historySeedSegments: resolveHistorySeedSegments(restoreInfo, opts, minted, effectiveRows),
      detectColdRestore
    }
    activeSpawnContext = context
    const result = await this.createOrAttachSpawn(context, context.historySeedSegments)
    observeDaemonRustPtyHostLaunch(this.client.getDaemonIdentity(), result.rustPtyHostLaunch)
    if (result.isNew && !attachOnly) {
      // Not awaited: the app-side read behind it can sit on an unanswered macOS folder prompt.
      void reportDaemonPtyCwdVerdict({
        cwd: context.effectiveCwd,
        cwdReadableByDaemon: result.cwdReadableByDaemon,
        pidPath: this.pidPath,
        daemonIdentity: this.client.getDaemonIdentity()
      })
    }
    return this.finishSpawn(context, result)
  }

  protected resultForExitBeforeSpawnReply(
    sessionId: string,
    result: CreateOrAttachResult,
    operation: PendingDaemonSpawnOperation
  ): PtySpawnResult | null {
    const knownIncarnationId = this.sessionIncarnations.get(sessionId)
    const matchingExit = (operation.exitsBySessionId.get(sessionId) ?? []).find(
      (exit) =>
        !(exit.incarnationId && operation.ignoredExitIncarnationIds.has(exit.incarnationId)) &&
        ((exit.incarnationId === undefined &&
          result.incarnationId === undefined &&
          knownIncarnationId === undefined) ||
          (exit.incarnationId !== undefined &&
            result.incarnationId !== undefined &&
            exit.incarnationId === result.incarnationId))
    )
    if (!matchingExit) {
      return null
    }
    if (result.incarnationId) {
      this.sessionIncarnations.set(sessionId, result.incarnationId)
    }
    this.clearExitedSessionState(sessionId, matchingExit.code, result.incarnationId)
    // Exit can beat control or recovery work; return its proof without republishing dead session state.
    const exitedResult: PtySpawnResult = {
      id: sessionId,
      exitedBeforeSpawnReply: true,
      ...(matchingExit.cause ? { exitCause: matchingExit.cause } : {}),
      ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
      ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
      ...(!result.isNew ? { isReattach: true } : {})
    }
    return exitedResult
  }

  didExitBeforeSpawnReply(result: PtySpawnResult): boolean {
    return result.exitedBeforeSpawnReply === true
  }
}
