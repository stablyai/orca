import { withManagedDataAccount } from '../../../managed-data-accounts/launch-environment'
import { stat } from 'node:fs/promises'
import { withClaudeProfileTerminalEnv } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { customCliNamesClaudeFolder } from '../../../claude-accounts/runtime-auth/pane-launch-account'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  applyClaudeAccountPinEnv,
  decodeClaudeAccountPin
} from '../../../../shared/agent-accounts/claude/claude-account-pin'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { isTerminalLeafId } from '../../../../shared/workspace-layout/stable-pane-id'
import { getProvider } from '../../../providers/pty/registry'
import {
  isClaudeLaunchCommand,
  recoverFreshSpawnProviderRouting,
  routesFreshSpawnsToLocalProvider
} from '../../../pty/host-env/fresh-spawn-routing'
import {
  mintPtySessionId,
  ptySessionIdForAgentCreateOperation
} from '../../../daemon/sessions/pty-session-id'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import {
  isRuntimeWslBackgroundStart,
  markRuntimeWindowsFallbackSpawn,
  type RuntimePtySpawnState
} from './spawn-state'
import { localPtySpawnCwd } from '../../../pty/host-env/spawn-cwd'
import { resolvePtySpawnStartupTarget } from '../../../pty/host-env/spawn-startup-target'
import { resolvePtySpawnHostEnv } from '../spawn/spawn-host-env'
import { droppedCodexResumeAgentCommand } from '../../../pty/host-env/codex-resume'
import type { RuntimeCodexRestartEntry } from '../../../pty/host-env/codex-restart-runtime'
import { ptySpawnPaneFromIds, stampPtySpawnPaneEnv } from '../../../pty/host-env/spawn-pane-env'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  ensureJcodeRuntimeDir,
  JCODE_RUNTIME_DIR_ENV_KEY
} from '../../../../shared/agent-launch/startup/jcode-runtime-dir'

/** A folder pin whose account was removed would launch Claude signed out, in a folder it recreates;
 *  such a terminal takes the selection again. */
async function claudePinStillUsable(env: Record<string, string> | undefined): Promise<boolean> {
  const pin = decodeClaudeAccountPin(env?.[CLAUDE_ACCOUNT_PIN_ENV])
  if (pin?.kind !== 'config-dir') {
    return pin !== null
  }
  return stat(pin.configDir).then(
    (info) => info.isDirectory(),
    () => false
  )
}

export async function prepareRuntimePtySpawn(
  ctx: RuntimePtySpawnState,
  codexAccountRestart?: RuntimeCodexRestartEntry
): Promise<PtySpawnResult | null> {
  const args = ctx.args
  if (!ctx.preAdoptedStablePane) {
    const admission = ctx.deps.assertWorkspaceAcceptsNewPty(
      args.worktreeId,
      args.sessionId,
      localPtySpawnCwd(args),
      // Main's background start must not stat a stopped distro's folder as a user act.
      args.wslUserAct !== true,
      args.connectionId
    )
    if (admission) {
      ctx.startAdmission = await admission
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
  const pinsHostClaude =
    !args.connectionId &&
    ctx.codexSelectionTarget.runtime === 'host' &&
    (await claudePinStillUsable(args.env))
  // A move outranks the folder a custom agent names.
  const namesClaudeFolder =
    !pinsHostClaude && customCliNamesClaudeFolder(args.env, ctx.codexSelectionTarget)
  if (!namesClaudeFolder) {
    args.env = withClaudeProfileTerminalEnv(args.env, ctx.codexSelectionTarget)
  }
  const prepareClaudeAuth = ctx.deps.prepareClaudeAuth
  ctx.claudeAuth =
    ctx.isClaudeLaunch && !namesClaudeFolder && prepareClaudeAuth
      ? await (pinsHostClaude
          ? // The pin replaces the selection's folder, so a selected account that fails setup can't block it.
            Promise.resolve()
              .then(() => prepareClaudeAuth(ctx.codexSelectionTarget))
              .catch(() => null)
          : prepareClaudeAuth(ctx.codexSelectionTarget))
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
  // After the selection's patch: a pinned terminal keeps its own Claude folder over it.
  const pinned = applyClaudeAccountPinEnv(ctx.env, pinsHostClaude, process.env)
  ctx.env = pinned.env
  if (pinned.envToDelete.length > 0) {
    args.envToDelete = [...(args.envToDelete ?? []), ...pinned.envToDelete]
  }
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
  const hostEnv = await resolvePtySpawnHostEnv({
    savedRestore: args.resumeOrigin === 'saved' && !codexAccountRestart,
    isRemote: Boolean(args.connectionId),
    savedCodexAccountId: codexAccountRestart ? undefined : ctx.savedCodexAccountId,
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
    resumeOnSelectedAccount: codexAccountRestart?.resumeOnSelectedAccount === true,
    emptySessionIdSkipsHostEnv: true,
    // The distro may stop after the hold read: a background start's prep must not wake it.
    wslPassiveRestore: args.wslUserAct !== true,
    requestedAgentTeamsPath: ctx.requestedAgentTeamsPath,
    provider: ctx.provider,
    deps:
      codexAccountRestart && 'prepared' in codexAccountRestart
        ? { ...ctx.deps, prepareCodexResumeHome: () => codexAccountRestart.prepared ?? null }
        : ctx.deps
  })
  if (hostEnv.codexResumeLaunch.codexResumeHome?.windowsRestartKeptOldAccount === true) {
    markRuntimeWindowsFallbackSpawn(ctx)
  }
  ctx.codexResumeLaunch = hostEnv.codexResumeLaunch
  ctx.agentResumeUnavailable = hostEnv.codexResumeLaunch.notifyResumeUnavailable
  if (hostEnv.codexResumeLaunch.droppedResumeArgv && args.launchConfig) {
    args.launchConfig = {
      ...args.launchConfig,
      agentCommand:
        droppedCodexResumeAgentCommand(hostEnv.codexResumeLaunch) ?? args.launchConfig.agentCommand
    }
  }
  args.launchConfig = withManagedDataAccount(args.launchConfig, hostEnv.dataAccountId)
  ctx.dataAccountAttachOnly = hostEnv.dataAccountAttachOnly
  ctx.launchCommand = hostEnv.launchCommand
  ctx.codexResumeArgvDropped = hostEnv.codexResumeLaunch.droppedResumeArgv
  ctx.codexResumeUnavailable = hostEnv.codexResumeLaunch.notifyResumeUnavailable
  ctx.env = hostEnv.env
  ctx.selectedCodexHomePath = hostEnv.selectedCodexHomePath
  ctx.codexLaunchAccount = hostEnv.codexLaunchAccount
  ctx.codexResumeHomeSelected = hostEnv.codexResumeHomeSelected
  ctx.skipCodexHomeEnv = hostEnv.skipCodexHomeEnv
  ctx.stripInheritedOrcaCodexHome = hostEnv.stripInheritedOrcaCodexHome
  ctx.validateCodexResumeDispatch = hostEnv.validateCodexResumeDispatch

  return null
}
