import { isNativeWindowsLocalPtySpawn } from '../../../runtime/terminal/output/terminal-model-query-authority'
import { resolvePtySpawnHostEnv } from '../host-env/spawn-host-env'
import type { PtyIpcSpawnState } from './spawn-state'
import { resolvePtyIpcStartupTarget } from './spawn-preflight'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { CODEX_WINDOWS_RESTART_REFUSED } from '../../../codex/history/resume/codex-windows-restart-rollout'
import { dropAgentResumeArgvFromCommand } from '../../../../shared/agent-launch/startup/agent-resume-argv-drop'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'

export function provePtyIpcWindowsCodexRestart(ctx: PtyIpcSpawnState): Promise<void> | undefined {
  const { args, deps } = ctx
  const settings = deps.getSettings?.()
  if (
    process.platform !== 'win32' ||
    args.connectionId ||
    args.launchAgent !== 'codex' ||
    !settings ||
    !isCodexHistorySharedAcrossAccounts(settings)
  ) {
    return
  }
  return verifyWindowsCodexRestart(ctx)
}

async function verifyWindowsCodexRestart(ctx: PtyIpcSpawnState): Promise<void> {
  const { args, deps } = ctx
  const { codexSelectionTarget } = await resolvePtyIpcStartupTarget(ctx)
  if (codexSelectionTarget.runtime === 'wsl') {
    return
  }
  const providerSession = normalizeAgentProviderSession(args.resumeProviderSession)
  if (!providerSession || providerSession.key !== 'session_id') {
    throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
  }
  requireCodexRestartCommand(providerSession, args.command, args.env)
  const proof = deps.prepareCodexResumeHome({
    launchAgent: 'codex',
    providerSession,
    target: codexSelectionTarget,
    useSelectedAccount: true,
    proveSharedWindowsRestart: true
  })
  const result = await proof?.preparation
  if (!proof || result?.outcome !== 'resume' || !result.windowsRestart) {
    throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
  }
  ctx.windowsCodexRestart = proof
}

function requireCodexRestartCommand(
  providerSession: NonNullable<PtyIpcSpawnState['args']['resumeProviderSession']>,
  command: string | undefined,
  env: Record<string, string> | undefined
): void {
  const launchesSameSession = (value: string | undefined) =>
    !!value &&
    dropAgentResumeArgvFromCommand({ agent: 'codex', command: value, providerSession }).status ===
      'dropped'
  const sequenced = env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  if (!launchesSameSession(command) || (sequenced && !launchesSameSession(sequenced))) {
    throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
  }
}

export async function assemblePtyIpcSpawnCodexEnv(ctx: PtyIpcSpawnState): Promise<void> {
  const args = ctx.args
  ctx.effectiveShellOverride = ctx.terminalRuntimeOptions.shellOverride
  ctx.nativeWindowsConptySpawn = isNativeWindowsLocalPtySpawn({
    connectionId: args.connectionId,
    cwd: args.cwd,
    shellOverride: ctx.effectiveShellOverride
  })
  if (
    ctx.windowsCodexRestart &&
    (!ctx.nativeWindowsConptySpawn || ctx.codexSelectionTarget.runtime === 'wsl')
  ) {
    throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
  }
  if (ctx.windowsCodexRestart) {
    const prepared = await ctx.windowsCodexRestart.preparation
    if (prepared?.outcome !== 'resume' || !prepared.windowsRestart) {
      throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
    }
    await prepared.windowsRestart.preparePinnedHome()
  }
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
    windowsCodexRestart: ctx.windowsCodexRestart,
    emptySessionIdSkipsHostEnv: false,
    wslPassiveRestore: args.wslPassiveRestore === true,
    requestedAgentTeamsPath: ctx.requestedAgentTeamsPath,
    provider: ctx.provider,
    deps: ctx.deps,
    mark: (phase) => ctx.spawnTiming.mark(phase)
  })
  if (ctx.windowsCodexRestart) {
    requireCodexRestartCommand(
      ctx.windowsCodexRestart.providerSession,
      hostEnv.launchCommand,
      hostEnv.baseEnv
    )
    if (!hostEnv.codexResumeHomeSelected) {
      throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
    }
  }
  ctx.codexResumeLaunch = hostEnv.codexResumeLaunch
  if (hostEnv.codexResumeLaunch.droppedResumeArgv && ctx.effectiveLaunchConfig) {
    ctx.effectiveLaunchConfig = {
      ...ctx.effectiveLaunchConfig,
      agentCommand: hostEnv.launchCommand ?? ctx.effectiveLaunchConfig.agentCommand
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
