import { isNativeWindowsLocalPtySpawn } from '../../../runtime/terminal/output/terminal-model-query-authority'
import { assertPreparedPtyAgentAccess } from '../../../agent-launch/access/project-agent-access-pty'
import { resolvePtySpawnHostEnv } from '../host-env/spawn-host-env'
import { droppedCodexResumeAgentCommand } from '../host-env/codex-resume'
import type { PtyIpcSpawnState } from './spawn-state'

export async function assemblePtyIpcSpawnCodexEnv(ctx: PtyIpcSpawnState): Promise<void> {
  const args = ctx.args
  ctx.effectiveShellOverride = ctx.terminalRuntimeOptions.shellOverride
  ctx.nativeWindowsConptySpawn = isNativeWindowsLocalPtySpawn({
    connectionId: args.connectionId,
    cwd: args.cwd,
    shellOverride: ctx.effectiveShellOverride
  })
  const hostEnv = await resolvePtySpawnHostEnv({
    launchAgent: args.launchAgent,
    command: args.command,
    resumeProviderSession: args.resumeProviderSession,
    env: ctx.baseEnv,
    cwd: ctx.cwd,
    shellOverride: ctx.effectiveShellOverride,
    expectedWslDistro: ctx.expectedWslDistro,
    codexSelectionTarget: ctx.codexSelectionTarget,
    preAdopted: Boolean(ctx.preAdoptedStablePane),
    isDaemonHostSpawn: ctx.isDaemonHostSpawn,
    sessionId: ctx.effectiveSessionId,
    callerNamedSession: args.sessionId !== undefined,
    mintedSessionId: ctx.ownsNewIncarnation,
    resumeOnSelectedAccount: Boolean(args.replacesPtyId),
    emptySessionIdSkipsHostEnv: false,
    wslPassiveRestore: args.wslPassiveRestore === true,
    requestedAgentTeamsPath: ctx.requestedAgentTeamsPath,
    provider: ctx.provider,
    deps: ctx.deps,
    mark: (phase) => ctx.spawnTiming.mark(phase)
  })
  ctx.codexResumeLaunch = hostEnv.codexResumeLaunch
  if (hostEnv.codexResumeLaunch.droppedResumeArgv && ctx.effectiveLaunchConfig) {
    ctx.effectiveLaunchConfig = {
      ...ctx.effectiveLaunchConfig,
      agentCommand:
        droppedCodexResumeAgentCommand(hostEnv.codexResumeLaunch) ??
        ctx.effectiveLaunchConfig.agentCommand
    }
  }
  ctx.launchCommand = hostEnv.launchCommand
  ctx.baseEnv = hostEnv.baseEnv
  ctx.env = hostEnv.env
  if (!ctx.preAdoptedStablePane) {
    const checked = await assertPreparedPtyAgentAccess({
      store: ctx.deps.store,
      workspaceId: args.worktreeId,
      cwd: ctx.cwd,
      agent: args.launchAgent ?? (ctx.isClaudeLaunch ? 'claude' : undefined),
      env: ctx.env,
      command: args.command,
      envToDelete: args.envToDelete,
      wsl: ctx.codexSelectionTarget?.runtime === 'wsl',
      selectedCodexHomePath: hostEnv.selectedCodexHomePath,
      skipCodexHomeEnv: hostEnv.skipCodexHomeEnv,
      stripInheritedOrcaCodexHome: hostEnv.stripInheritedOrcaCodexHome,
      cleanupSessionId: ctx.ownsNewIncarnation ? ctx.effectiveSessionId : undefined,
      connectionId: args.connectionId
    })
    if (checked) {
      ctx.env = checked.env
      args.envToDelete = checked.envToDelete
    }
  }
  ctx.selectedCodexHomePath = hostEnv.selectedCodexHomePath
  ctx.codexResumeHomeSelected = hostEnv.codexResumeHomeSelected
  ctx.skipCodexHomeEnv = hostEnv.skipCodexHomeEnv
  ctx.stripInheritedOrcaCodexHome = hostEnv.stripInheritedOrcaCodexHome
  ctx.spawnTiming.mark('host_env')
}
