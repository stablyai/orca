import { withManagedDataAccount } from '../../../managed-data-accounts/launch-environment'
import { isNativeWindowsLocalPtySpawn } from '../../../runtime/terminal/output/terminal-model-query-authority'
import { attachOnlyViewOf } from '../../../pty/delivery/attach-only-view'
import { resolvePtySpawnHostEnv } from '../spawn/spawn-host-env'
import { droppedCodexResumeAgentCommand } from '../../../pty/host-env/codex-resume'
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
    savedRestore: args.resumeOrigin === 'saved' && !args.replacesPtyId,
    isRemote: Boolean(args.connectionId),
    savedCodexAccountId: ctx.savedCodexAccountId,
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
  ctx.effectiveLaunchConfig = withManagedDataAccount(
    ctx.effectiveLaunchConfig,
    hostEnv.dataAccountId
  )
  ctx.dataAccountAttachOnly = hostEnv.dataAccountAttachOnly
  ctx.launchCommand = hostEnv.launchCommand
  ctx.baseEnv = hostEnv.baseEnv
  ctx.env = hostEnv.env
  ctx.selectedCodexHomePath = hostEnv.selectedCodexHomePath
  ctx.codexLaunchAccount = hostEnv.codexLaunchAccount
  ctx.codexResumeHomeSelected = hostEnv.codexResumeHomeSelected
  ctx.skipCodexHomeEnv = hostEnv.skipCodexHomeEnv
  ctx.stripInheritedOrcaCodexHome = hostEnv.stripInheritedOrcaCodexHome
  ctx.validateCodexResumeDispatch = hostEnv.validateCodexResumeDispatch
  ctx.spawnTiming.mark('host_env')
}
