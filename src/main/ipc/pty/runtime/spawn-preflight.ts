import { withClaudeProfileTerminalEnv } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { isTerminalLeafId } from '../../../../shared/workspace-layout/stable-pane-id'
import { getProvider } from '../provider/registry'
import {
  isClaudeLaunchCommand,
  recoverFreshSpawnProviderRouting,
  routesFreshSpawnsToLocalProvider
} from '../host-env/fresh-spawn-routing'
import {
  mintPtySessionId,
  ptySessionIdForAgentCreateOperation
} from '../../../daemon/sessions/pty-session-id'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { isRuntimeWslBackgroundStart, type RuntimePtySpawnState } from './spawn-state'
import { localPtySpawnCwd } from '../host-env/spawn-cwd'
import { resolvePtySpawnStartupTarget } from '../host-env/spawn-startup-target'
import { resolvePtySpawnHostEnv } from '../host-env/spawn-host-env'
import { droppedCodexResumeAgentCommand } from '../host-env/codex-resume'
import {
  markRuntimeWindowsFallbackSpawn,
  type RuntimeCodexRestartEntry
} from '../host-env/codex-restart-runtime'
import { prepareWindowsCodexAccountRestartAfterExit } from '../host-env/windows-codex-restart-after-exit'
import { ptySpawnPaneFromIds, stampPtySpawnPaneEnv } from '../host-env/spawn-pane-env'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  ensureJcodeRuntimeDir,
  JCODE_RUNTIME_DIR_ENV_KEY
} from '../../../../shared/agent-launch/startup/jcode-runtime-dir'

export async function prepareRuntimePtySpawn(
  ctx: RuntimePtySpawnState,
  codexAccountRestart?: RuntimeCodexRestartEntry
): Promise<PtySpawnResult | null> {
  const args = ctx.args
  ctx.codexRestartKeptOldAccount = undefined
  if (!ctx.preAdoptedStablePane) {
    const admission = ctx.deps.assertWorkspaceAcceptsNewPty(
      args.worktreeId,
      args.sessionId,
      localPtySpawnCwd(args),
      // Main's background start must not stat a stopped distro's folder as a user act (E9).
      args.wslUserAct !== true,
      args.connectionId
    )
    if (admission) {
      await admission
    }
  }
  // SSH execution is rejected here; remaining preparation belongs to this machine.
  ctx.provider = getProvider(getConnectionExecutionHostId(args.connectionId))
  const freshSpawnRecovery = ctx.preAdoptedStablePane
    ? undefined
    : recoverFreshSpawnProviderRouting(ctx.provider, args.sessionId, args.isNewSession)
  if (freshSpawnRecovery) {
    await freshSpawnRecovery
  }
  ctx.isClaudeLaunch = !ctx.preAdoptedStablePane && isClaudeLaunchCommand(args.command)
  ctx.isDaemonHostSpawn =
    !(ctx.provider instanceof LocalPtyProvider) && !routesFreshSpawnsToLocalProvider(ctx.provider)
  ctx.callerRequestedSessionId = args.sessionId
  ctx.requestedSessionId =
    ctx.callerRequestedSessionId ??
    (ctx.isDaemonHostSpawn && args.agentSessionCreateOperationId
      ? ptySessionIdForAgentCreateOperation(args.worktreeId, args.agentSessionCreateOperationId)
      : undefined)
  ctx.sessionId =
    ctx.requestedSessionId ??
    (ctx.isDaemonHostSpawn ? mintPtySessionId(args.worktreeId) : undefined)
  ctx.effectiveSessionAppId = ctx.sessionId
  ctx.ownsNewIncarnation =
    !ctx.preAdoptedStablePane &&
    ctx.isDaemonHostSpawn &&
    (ctx.callerRequestedSessionId === undefined || args.isNewSession === true)
  // Runtime requests use planned command runtime, or project runtime plus explicit --shell; they have no renderer runtime.
  const target = await resolvePtySpawnStartupTarget({
    worktreeId: args.worktreeId,
    cwd: args.cwd,
    sessionId: ctx.sessionId,
    connectionId: args.connectionId,
    shellOverride: args.shellOverride,
    plannedPty: args.launchRuntime?.pty,
    projectRuntimeSource: {
      kind: 'store',
      store: ctx.deps.store,
      workspace: args.resolvedWorkspace,
      connectionId: args.connectionId,
      tabId: args.tabId
    },
    preAdopted: ctx.preAdoptedStablePane !== null,
    getSettings: ctx.deps.getSettings,
    resolveStartupCwd: (id, cwd, fallback) =>
      ctx.deps.resolvePtySpawnStartupCwd(id, cwd, fallback, args.connectionId),
    // The same verdict as spawn-options' `wslBackgroundStart`, held before the cwd probe and any provider.
    ...(isRuntimeWslBackgroundStart(ctx)
      ? { wslStartHold: { wslBackgroundStart: true, sessionId: ctx.sessionId } }
      : {})
  })
  ctx.cwd = target.cwd
  ctx.requestedCwd = target.requestedCwd
  ctx.prevalidatedCwd = target.prevalidatedCwd
  ctx.startupCwdFallback = target.startupCwdFallback
  ctx.correctStartupCwd = target.correctStartupCwd
  ctx.terminalRuntimeOptions = target.terminalRuntimeOptions
  ctx.daemonShellOverride = ctx.terminalRuntimeOptions.shellOverride
  ctx.expectedWslDistro = target.expectedWslDistro
  ctx.gitBashAvailable = target.gitBashAvailable
  ctx.wslHoldReadAnchor = target.wslHoldReadAnchor
  ctx.codexSelectionTarget = target.codexSelectionTarget
  args.env = withClaudeProfileTerminalEnv(args.env, ctx.codexSelectionTarget)
  ctx.claudeAuth =
    ctx.isClaudeLaunch && ctx.deps.prepareClaudeAuth
      ? await ctx.deps.prepareClaudeAuth(ctx.codexSelectionTarget)
      : null

  ctx.shouldPersistHostSessionBinding = args.persistHostSessionBinding === true
  if (ctx.shouldPersistHostSessionBinding) {
    if (
      !ctx.deps.store ||
      typeof args.worktreeId !== 'string' ||
      typeof args.tabId !== 'string' ||
      !isValidTerminalTabId(args.tabId) ||
      typeof args.leafId !== 'string' ||
      !isTerminalLeafId(args.leafId)
    ) {
      throw new Error('Cannot persist runtime PTY binding without worktreeId, tabId, and leafId')
    }
    ctx.hostSessionBinding = {
      store: ctx.deps.store,
      worktreeId: args.worktreeId,
      tabId: args.tabId,
      leafId: args.leafId,
      ...(args.expectedSourceBinding ? { expectedSourceBinding: args.expectedSourceBinding } : {}),
      ...(args.placement ? { placement: args.placement } : {})
    }
  }
  ctx.env = ctx.claudeAuth ? { ...args.env, ...ctx.claudeAuth.envPatch } : args.env
  ctx.requestedAgentTeamsPath = ctx.env?.ORCA_AGENT_TEAMS_TEAM_ID
    ? ctx.env[resolvePathEnvKey(ctx.env, process.platform)]
    : undefined
  if (args.preAllocatedHandle) {
    ctx.env = { ...ctx.env, ORCA_TERMINAL_HANDLE: args.preAllocatedHandle }
  }
  if (ctx.env) {
    // Clone caller environment before injection; another split may reuse it.
    ctx.env = { ...ctx.env }
    const pane = ptySpawnPaneFromIds(args)
    const jcodeEnv = pane ? await ensureJcodeRuntimeDir(pane.paneKey) : undefined
    stampPtySpawnPaneEnv(ctx.env, {
      pane,
      jcodeRuntimeDir: jcodeEnv?.[JCODE_RUNTIME_DIR_ENV_KEY]
    })
  }
  let runtimeCodexAccountRestart = codexAccountRestart
  if (process.platform === 'win32' && runtimeCodexAccountRestart?.windowsExitedRestart) {
    const windowsRestart = runtimeCodexAccountRestart.windowsExitedRestart
    if (!args.resumeProviderSession && windowsRestart.providerSession) {
      args.resumeProviderSession = windowsRestart.providerSession
    }
    const settings = ctx.deps.getSettings?.()
    let preparedResult = ctx.windowsExitedCodexRestartPrepared?.result
    const reusable =
      preparedResult !== undefined &&
      (preparedResult === null || preparedResult.releaseWindowsWriterHold !== undefined)
    if (!reusable) {
      preparedResult = await prepareWindowsCodexAccountRestartAfterExit({
        restart: windowsRestart,
        resumeProviderSession: args.resumeProviderSession,
        command: args.command,
        launchEnv: ctx.env,
        shareHistoryAcrossAccounts: settings?.codexShareHistoryAcrossAccounts !== false,
        settings,
        prepareCodexResumeHome: ctx.deps.prepareCodexResumeHome
      })
      ctx.windowsExitedCodexRestartPrepared =
        preparedResult === null || preparedResult.releaseWindowsWriterHold
          ? { result: preparedResult }
          : undefined
    }
    runtimeCodexAccountRestart = preparedResult
      ? {
          resumeOnSelectedAccount: preparedResult.keptOldAccount !== true,
          prepared: preparedResult.prepared
        }
      : { resumeOnSelectedAccount: false }
    if (preparedResult?.keptOldAccount === true) {
      ctx.codexRestartKeptOldAccount = true
    }
    if (preparedResult?.releaseWindowsWriterHold) {
      ctx.releaseWindowsWriterHold = preparedResult.releaseWindowsWriterHold
    }
  }
  const hostEnv = await resolvePtySpawnHostEnv({
    launchAgent: args.launchAgent,
    command: args.command,
    resumeProviderSession: args.resumeProviderSession,
    env: ctx.env,
    cwd: ctx.cwd,
    shellOverride: ctx.daemonShellOverride,
    expectedWslDistro: ctx.expectedWslDistro,
    codexSelectionTarget: ctx.codexSelectionTarget,
    preAdopted: Boolean(ctx.preAdoptedStablePane),
    reattachCandidate: Boolean(
      ctx.callerRequestedSessionId !== undefined && args.isNewSession !== true
    ),
    isDaemonHostSpawn: ctx.isDaemonHostSpawn,
    sessionId: ctx.sessionId,
    callerNamedSession: ctx.callerRequestedSessionId !== undefined,
    mintedSessionId: ctx.requestedSessionId === undefined,
    resumeOnSelectedAccount: runtimeCodexAccountRestart?.resumeOnSelectedAccount === true,
    emptySessionIdSkipsHostEnv: true,
    // The distro may stop after the hold read: a background start's prep must not wake it (E9).
    wslPassiveRestore: args.wslUserAct !== true,
    requestedAgentTeamsPath: ctx.requestedAgentTeamsPath,
    provider: ctx.provider,
    deps:
      runtimeCodexAccountRestart && 'prepared' in runtimeCodexAccountRestart
        ? { ...ctx.deps, prepareCodexResumeHome: () => runtimeCodexAccountRestart.prepared ?? null }
        : ctx.deps
  })
  if (hostEnv.codexResumeLaunch.codexResumeHome?.windowsRestartKeptOldAccount === true) {
    markRuntimeWindowsFallbackSpawn(ctx)
    ctx.codexRestartKeptOldAccount = true
  }
  if (hostEnv.codexResumeLaunch.codexResumeHome?.releaseWindowsWriterHold) {
    ctx.releaseWindowsWriterHold =
      hostEnv.codexResumeLaunch.codexResumeHome.releaseWindowsWriterHold
  }
  ctx.agentResumeUnavailable = hostEnv.codexResumeLaunch.notifyResumeUnavailable
  if (hostEnv.codexResumeLaunch.droppedResumeArgv && args.launchConfig) {
    args.launchConfig = {
      ...args.launchConfig,
      agentCommand:
        droppedCodexResumeAgentCommand(hostEnv.codexResumeLaunch) ?? args.launchConfig.agentCommand
    }
  }
  ctx.launchCommand = hostEnv.launchCommand
  ctx.codexResumeArgvDropped = hostEnv.codexResumeLaunch.droppedResumeArgv
  ctx.codexResumeUnavailable = hostEnv.codexResumeLaunch.notifyResumeUnavailable
  ctx.env = hostEnv.env
  ctx.selectedCodexHomePath = hostEnv.selectedCodexHomePath
  ctx.codexResumeHomeSelected = hostEnv.codexResumeHomeSelected
  ctx.skipCodexHomeEnv = hostEnv.skipCodexHomeEnv
  ctx.stripInheritedOrcaCodexHome = hostEnv.stripInheritedOrcaCodexHome
  ctx.validateCodexResumeDispatch = hostEnv.validateCodexResumeDispatch

  return null
}
