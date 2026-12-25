import { isNativeWindowsLocalPtySpawn } from '../../../runtime/terminal/output/terminal-model-query-authority'
import { attachOnlyViewOf } from '../pane/attach-only-view'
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
    attachOnlyView: Boolean(attachOnlyViewOf(args)),
    reattachCandidate: Boolean(args.sessionId !== undefined && !ctx.ownsNewIncarnation),
    isDaemonHostSpawn: ctx.isDaemonHostSpawn,
    sessionId: ctx.effectiveSessionId,
    callerNamedSession: args.sessionId !== undefined,
    mintedSessionId: ctx.ownsNewIncarnation,
    resumeOnSelectedAccount: Boolean(args.replacesPtyId),
    emptySessionIdSkipsHostEnv: false,
    wslPassiveRestore: args.wslPassiveRestore === true,
    // Callers that replace or only attach to a terminal stop waiting; a failed reconnect starts
    // again by itself; a restore nobody asked for must not start a distro stopped since.
    slowWslStartPane:
      args.sessionId ||
      args.replacesPtyId ||
      attachOnlyViewOf(args) ||
      args.wslPassiveRestore === true
        ? undefined
        : {
            paneKey: ctx.reservationPaneKey,
            worktreeId: args.worktreeId,
            askedAt: ctx.spawnRequestedAt
          },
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
  ctx.selectedCodexHomePath = hostEnv.selectedCodexHomePath
  ctx.codexResumeHomeSelected = hostEnv.codexResumeHomeSelected
  ctx.skipCodexHomeEnv = hostEnv.skipCodexHomeEnv
  ctx.stripInheritedOrcaCodexHome = hostEnv.stripInheritedOrcaCodexHome
  ctx.validateCodexResumeDispatch = hostEnv.validateCodexResumeDispatch
  ctx.refuseIfSlept = hostEnv.refuseIfSlept
  ctx.spawnTiming.mark('host_env')
}
