import { isNativeWindowsLocalPtySpawn } from '../../../runtime/terminal/output/terminal-model-query-authority'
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
  const restoreCommand = ctx.codexResumeLaunch.droppedResumeArgv
  ctx.codexResumeLaunch = hostEnv.codexResumeLaunch
  if ((restoreCommand || ctx.codexResumeLaunch.droppedResumeArgv) && ctx.effectiveLaunchConfig) {
    // A provisional check can drop the resume command. Restore only that field so the
    // environment prepared for this pane (including a refreshed Teams leader) survives.
    const freshCommand = ctx.codexResumeLaunch.droppedResumeArgv
      ? droppedCodexResumeAgentCommand(ctx.codexResumeLaunch)
      : undefined
    ctx.effectiveLaunchConfig = {
      ...ctx.effectiveLaunchConfig,
      agentCommand: freshCommand ?? args.launchConfig?.agentCommand
    }
  }
  ctx.launchCommand = hostEnv.launchCommand
  ctx.baseEnv = hostEnv.baseEnv
  ctx.env = hostEnv.env
  ctx.selectedCodexHomePath = hostEnv.selectedCodexHomePath
  ctx.codexResumeHomeSelected = hostEnv.codexResumeHomeSelected
  ctx.skipCodexHomeEnv = hostEnv.skipCodexHomeEnv
  ctx.stripInheritedOrcaCodexHome = hostEnv.stripInheritedOrcaCodexHome
  ctx.spawnTiming.mark('host_env')
}
