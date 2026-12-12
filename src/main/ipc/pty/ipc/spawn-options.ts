import { isRestoreSpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { beginPtySpawnForWorktree } from '../host-env/fresh-spawn-routing'
import { makePaneSpawnReservationKey } from '../pane/spawn-reservation'
import { assemblePtySpawnLaunchOptions, seedPtySpawnSize } from '../spawn/spawn-options-assembly'
import { assemblePtySpawnEnvDeletions } from '../spawn/spawn-env-deletions'
import { prepareAntigravityAccountForSpawnOptions } from '../../../antigravity/native-account-launch'
import type { PtyIpcSpawnState } from './spawn-state'
import { ptyAgentAccessCheck } from '../spawn/agent-access-check'

/** Carries deletions to provider-owned environments, including persistent older daemons. */
export async function buildPtyIpcSpawnOptions(
  ctx: PtyIpcSpawnState,
  accessOnly = false
): Promise<void> {
  const args = ctx.args
  const settings = ctx.deps.getSettings?.()
  const deletions = assemblePtySpawnEnvDeletions({
    env: ctx.preAllocatedHandle
      ? { ...ctx.env, ORCA_TERMINAL_HANDLE: ctx.preAllocatedHandle }
      : ctx.env,
    callerEnvToDelete: args.envToDelete,
    agentTeamsEnvToDelete: ctx.agentTeamsEnvToDelete ?? [],
    isDaemonHostSpawn: ctx.isDaemonHostSpawn,
    connectionId: args.connectionId,
    skipCodexHomeEnv: ctx.skipCodexHomeEnv,
    stripInheritedOrcaCodexHome: ctx.stripInheritedOrcaCodexHome,
    codexResumeHomeSelected: ctx.codexResumeHomeSelected,
    settings
  })
  ctx.combinedEnvToDelete = deletions.envToDelete
  const checkAccess = ptyAgentAccessCheck({
    store: ctx.deps.store,
    workspaceId: args.worktreeId,
    cwd: ctx.cwd,
    agent: args.launchAgent ?? (ctx.isClaudeLaunch ? 'claude' : undefined),
    command: args.command,
    connectionId: args.connectionId,
    wsl: ctx.codexSelectionTarget.runtime === 'wsl',
    selectedCodexHomePath: ctx.selectedCodexHomePath,
    skipCodexHomeEnv: ctx.skipCodexHomeEnv,
    stripInheritedOrcaCodexHome: ctx.stripInheritedOrcaCodexHome,
    cleanupSessionId: ctx.ownsNewIncarnation ? ctx.effectiveSessionId : undefined
  })
  const launch = await assemblePtySpawnLaunchOptions({
    args,
    env: deletions.env,
    envToDelete: ctx.combinedEnvToDelete,
    launchCommand: ctx.launchCommand,
    cwd: ctx.cwd,
    prevalidatedCwd: ctx.prevalidatedCwd,
    isDaemonHostSpawn: ctx.isDaemonHostSpawn,
    preAdoptedStablePane: ctx.preAdoptedStablePane !== null,
    isNewSession: ctx.ownsNewIncarnation,
    codexRuntime: ctx.codexSelectionTarget.runtime,
    expectedWslDistro: ctx.expectedWslDistro,
    requestedAgentTeamsPath: ctx.requestedAgentTeamsPath,
    selectedCodexHomePath: ctx.selectedCodexHomePath,
    shellOverride: ctx.effectiveShellOverride,
    gitBashAvailable: ctx.gitBashAvailable,
    paneKey: ctx.reservationPaneKey,
    sessionId: ctx.effectiveSessionId,
    // Window callers may declare restore intents only; other intents belong to the host.
    spawnIntent: isRestoreSpawnIntent(args.spawnIntent) ? args.spawnIntent : undefined,
    getSettings: ctx.deps.getSettings,
    store: ctx.deps.store,
    assertAgentAccess: ctx.preAdoptedStablePane
      ? undefined
      : async (spawn, shell) => {
          await checkAccess(spawn, shell)
          ctx.recheckAgentAccess = (codexHomes) =>
            !ctx.spawnOptions.command && !ctx.spawnOptions.launchAgent
              ? Promise.resolve()
              : checkAccess(ctx.spawnOptions, shell, codexHomes)
        },
    claudeAuth: ctx.claudeAuth
  })
  ctx.spawnOptions = launch.spawnOptions
  if (accessOnly) {
    await ctx.recheckAgentAccess?.(ctx.codexResumeLaunch.codexResumeHome?.accessCheckHomes)
    return
  }
  if (args.wslPassiveRestore === true) {
    ctx.spawnOptions.wslPassiveRestore = true
  }
  if (ctx.wslHoldReadAnchor !== undefined) {
    ctx.spawnOptions.wslHoldReadAnchor = ctx.wslHoldReadAnchor
  }
  ctx.spawnEnv = launch.env
  if (launch.env) {
    ctx.deps.runtime?.shareClaudeAgentTeamsLeadMcpEnv(launch.env)
  }
  ctx.launchCommand = launch.launchCommand
  ctx.terminalMcp = launch.terminalMcp
  ctx.antigravityAccountNotice = ctx.preAdoptedStablePane
    ? undefined
    : await prepareAntigravityAccountForSpawnOptions({
        launchAgent: args.launchAgent,
        command:
          launch.spawnOptions.command ??
          args.command ??
          launch.launchCommand ??
          ctx.effectiveLaunchConfig?.agentCommand ??
          args.launchConfig?.agentCommand,
        connectionId: args.connectionId,
        isWsl: ctx.codexSelectionTarget.runtime === 'wsl',
        env: launch.env,
        envToDelete: ctx.combinedEnvToDelete,
        isDaemonHostSpawn: ctx.isDaemonHostSpawn,
        spawnOptions: launch.spawnOptions,
        onAccountPrepared: (accountId, selectionRevision) => {
          ctx.antigravityLaunchAccountId = accountId
          ctx.antigravityLaunchSelectionRevision = selectionRevision
        }
      })
  ctx.provisionalPtySize = seedPtySpawnSize({
    sessionId: ctx.effectiveSessionId,
    sessionAppId: ctx.effectiveSessionAppId,
    isFreshSessionId: ctx.ownsNewIncarnation,
    requestIsUnmeasured: args.initiallyHidden === true,
    startGridUnmeasured: args.initiallyHidden === true,
    cols: args.cols,
    rows: args.rows
  })
  const resolvedPaneSpawnReservationKey = makePaneSpawnReservationKey(
    args.worktreeId,
    args.connectionId,
    ctx.reservationPaneKey
  )
  if (
    ctx.paneSpawnReservationKey &&
    resolvedPaneSpawnReservationKey !== ctx.paneSpawnReservationKey
  ) {
    throw new Error('terminal_pane_identity_changed')
  }
  ctx.paneSpawnReservationKey = resolvedPaneSpawnReservationKey
  ctx.finishTerminalInstall = beginPtySpawnForWorktree(args.worktreeId, ctx.cwd, args.connectionId)
  ctx.initiallyHidden = args.initiallyHidden === true
  // Mark daemon PTYs hidden before early output; renderer reset can still clear this attachment-owned mark after preflight.
  ctx.preSpawnHiddenMarkId =
    ctx.initiallyHidden && ctx.isDaemonHostSpawn && ctx.effectiveSessionAppId !== undefined
      ? ctx.effectiveSessionAppId
      : null
  if (ctx.preSpawnHiddenMarkId !== null) {
    ctx.deps.transitionSpawnHiddenRendererPtyDeliveryState(ctx.preSpawnHiddenMarkId, true)
  }
}
