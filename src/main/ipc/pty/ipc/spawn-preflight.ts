import { withClaudeProfileTerminalEnv } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeBoundTerminalRoute } from '../../../claude-accounts/profiles/routing/claude-bound-terminal-route'
import { mintPtySessionId } from '../../../daemon/sessions/pty-session-id'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import {
  isClaudeLaunchCommand,
  recoverFreshSpawnProviderRouting,
  routesFreshSpawnsToLocalProvider
} from '../../../pty/host-env/fresh-spawn-routing'
import { getProvider } from '../../../providers/pty/registry'
import { resolvePtySpawnStartupTarget } from '../../../pty/host-env/spawn-startup-target'
import type { PtyIpcSpawnState } from './spawn-state'
import { localPtySpawnCwd } from '../../../pty/host-env/spawn-cwd'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'

export async function preparePtyIpcSpawnPreflight(ctx: PtyIpcSpawnState): Promise<void> {
  const args = ctx.args
  // Establish local daemon identity before yielding so early output can be hidden; SSH execution is rejected here.
  ctx.provider = getProvider(getConnectionExecutionHostId(args.connectionId))
  ctx.isDaemonHostSpawn =
    !(ctx.provider instanceof LocalPtyProvider) && !routesFreshSpawnsToLocalProvider(ctx.provider)
  ctx.ownsNewIncarnation = args.sessionId === undefined && ctx.isDaemonHostSpawn
  ctx.effectiveSessionId =
    args.sessionId ?? (ctx.isDaemonHostSpawn ? mintPtySessionId(args.worktreeId) : undefined)
  ctx.effectiveSessionAppId = ctx.effectiveSessionId
  ctx.initiallyHidden = args.initiallyHidden === true
  ctx.preSpawnHiddenMarkId =
    ctx.initiallyHidden && ctx.isDaemonHostSpawn && ctx.effectiveSessionAppId !== undefined
      ? ctx.effectiveSessionAppId
      : null
  if (ctx.preSpawnHiddenMarkId !== null) {
    ctx.deps.transitionSpawnHiddenRendererPtyDeliveryState(ctx.preSpawnHiddenMarkId, true)
  }
  if (!ctx.earlyStablePaneOwner) {
    const admission = ctx.deps.assertWorkspaceAcceptsNewPty(
      args.worktreeId,
      args.sessionId,
      localPtySpawnCwd(args),
      args.wslPassiveRestore === true,
      args.connectionId
    )
    if (admission) {
      ctx.startAdmission = await admission
    }
  }
  ctx.spawnTiming.mark('stable_adoption_setup')
  ctx.preAdoptedStablePane = null
  ctx.spawnTiming.mark('stable_adoption')
  if (ctx.earlyStablePaneOwner && !ctx.preAdoptedStablePane) {
    const admission = ctx.deps.assertWorkspaceAcceptsNewPty(
      args.worktreeId,
      args.sessionId,
      localPtySpawnCwd(args),
      args.wslPassiveRestore === true,
      args.connectionId
    )
    if (admission) {
      ctx.startAdmission = await admission
    }
  }
  const freshSpawnRecovery = ctx.preAdoptedStablePane
    ? undefined
    : recoverFreshSpawnProviderRouting(ctx.provider, args.sessionId)
  if (freshSpawnRecovery) {
    await freshSpawnRecovery
    const previousHiddenMarkId = ctx.preSpawnHiddenMarkId
    ctx.isDaemonHostSpawn =
      !(ctx.provider instanceof LocalPtyProvider) && !routesFreshSpawnsToLocalProvider(ctx.provider)
    ctx.ownsNewIncarnation = args.sessionId === undefined && ctx.isDaemonHostSpawn
    ctx.effectiveSessionId =
      args.sessionId ?? (ctx.isDaemonHostSpawn ? mintPtySessionId(args.worktreeId) : undefined)
    ctx.effectiveSessionAppId = ctx.effectiveSessionId
    ctx.preSpawnHiddenMarkId =
      ctx.initiallyHidden && ctx.isDaemonHostSpawn && ctx.effectiveSessionAppId !== undefined
        ? ctx.effectiveSessionAppId
        : null
    if (previousHiddenMarkId !== ctx.preSpawnHiddenMarkId) {
      if (previousHiddenMarkId !== null) {
        ctx.deps.transitionSpawnHiddenRendererPtyDeliveryState(previousHiddenMarkId, false)
      }
      if (ctx.preSpawnHiddenMarkId !== null) {
        ctx.deps.transitionSpawnHiddenRendererPtyDeliveryState(ctx.preSpawnHiddenMarkId, true)
      }
    }
  }
  ctx.isClaudeLaunch = !ctx.preAdoptedStablePane && isClaudeLaunchCommand(args.command)
  // Stable caller IDs preserve reconnect state; failure cleanup must remove only IDs minted by this request.
  const target = await resolvePtySpawnStartupTarget({
    worktreeId: args.worktreeId,
    cwd: args.cwd,
    sessionId: ctx.effectiveSessionId,
    connectionId: args.connectionId,
    shellOverride: args.shellOverride,
    plannedPty: ctx.paneAgentLaunch?.launchRuntime?.pty,
    projectRuntimeSource: { kind: 'sent', projectRuntime: args.projectRuntime },
    preAdopted: ctx.preAdoptedStablePane !== null,
    getSettings: ctx.deps.getSettings,
    resolveStartupCwd: (id, cwd, fallback) =>
      ctx.deps.resolvePtySpawnStartupCwd(id, cwd, fallback, args.connectionId),
    ...(args.wslPassiveRestore === true
      ? {
          wslStartHold: {
            wslPassiveRestore: true,
            sessionId: ctx.effectiveSessionId,
            isNewSession: ctx.ownsNewIncarnation,
            attachOnly: args.attachOnlyView === true,
            // A restored pane's fresh start reattaches nothing; its new `wsl.exe` boots the distro too.
            ...(args.sessionId === undefined ? { wslBackgroundStart: true } : {})
          }
        }
      : {})
  })
  ctx.cwd = target.cwd
  ctx.prevalidatedCwd = target.prevalidatedCwd
  ctx.requestedCwd = target.requestedCwd
  ctx.correctStartupCwd = target.correctStartupCwd
  ctx.startupCwdFallback = target.startupCwdFallback
  ctx.terminalRuntimeOptions = target.terminalRuntimeOptions
  ctx.expectedWslDistro = target.expectedWslDistro
  ctx.gitBashAvailable = target.gitBashAvailable
  ctx.wslHoldReadAnchor = target.wslHoldReadAnchor
  ctx.codexSelectionTarget = target.codexSelectionTarget
  ctx.spawnTiming.mark('preflight')
  // A project bound to a Claude account opens its terminals on it, whatever is selected.
  const bound = await claudeBoundTerminalRoute(args.worktreeId, target.claudeSelectionTarget)
  args.env = bound
    ? { ...args.env, ...bound.envPatch }
    : withClaudeProfileTerminalEnv(args.env, target.claudeSelectionTarget)
  if (bound) {
    args.envToDelete = [...(args.envToDelete ?? []), ...bound.envToDelete]
  }
  if (bound && ctx.isClaudeLaunch) {
    // A refused setup fails this launch like the selection's would, never runs on shared history.
    await bound.ready
  }
  ctx.claudeAuth = !ctx.isClaudeLaunch
    ? null
    : (bound?.preparation ??
      (ctx.deps.prepareClaudeAuth
        ? await ctx.deps.prepareClaudeAuth(target.claudeSelectionTarget)
        : null))
  ctx.spawnTiming.mark('auth')
}
