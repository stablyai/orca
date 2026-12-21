import { readPersistedWindowsPathSegmentsAsync } from '../../../pty/environment/windows-environment-path'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { stampRuntimeSourceEnv } from '../../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { isClaudeSideloadingRefused } from '../../../claude/configuration/claude-sideload-policy'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { isAgentStatusHooksEnabled } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  awaitWslAgentPluginGuestReadiness,
  loadWslHookRelayManager
} from '../../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import type { CodexSessionResumePreparation } from '../../../codex/history/resume/codex-session-resume-home'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { isSafePtySessionId } from '../../../daemon/sessions/pty-session-id'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { stampWslOrchestrationCompatibilityHost } from '../../../pty/shell-startup/wsl-orca-env'
import { getRuntimeSourceStamp } from '../../../runtime/hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { buildPtyHostEnv } from './assembly'
import { resolvePinnedCodexLaunchHome } from './codex-pinned-launch-home'
import { applyGrantedLaunchLogin } from '../../../runtime/orchestration/worker-accounts/worker-account-grant-spawn'
import { detectBareShellPluginAgentsOnPath } from '../../../agent-hooks/installation/bare-shell-plugin-agent-presence'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { runAsWslLaunchUserAct } from '../../../wsl/discovery/wsl-background-exec-gate'
import {
  codexHomePathsEqual,
  getCompatibleSelectedCodexHomePath,
  resolveCodexHomeAfterManagedAuthReadiness,
  shouldSkipCodexHomeEnvForWindowsShell,
  shouldStripInheritedOrcaCodexHome
} from './codex-home'
import {
  bindCodexResumeDispatchValidator,
  shouldSkipCodexResumePrep,
  type CodexResumeLaunch,
  type PrepareCodexResumeHomeArgs,
  type PreparedCodexResumeHome
} from './codex-resume'
import { inheritOmpLaunchEnvironment } from './omp-launch-environment'
import { createPtyHostBaseEnv, promoteAgentTeamsShimPath } from './path'
import type { GetSelectedCodexHomePath } from './types'
import { clearProviderPtyState } from '../provider/state-cleanup'

export type PtySpawnCodexResumeDeps = {
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null
  resolveCodexResumeLaunch: (
    command: string | undefined,
    prepared: PreparedCodexResumeHome
  ) => Promise<CodexResumeLaunch>
  noCodexResumeLaunch: (command: string | undefined) => CodexResumeLaunch
  reconcileSharedRuntimeResumeHome: (
    resumeHome: Extract<CodexSessionResumePreparation, { outcome: 'resume' }>,
    resolveCurrent: () => string | null | Promise<string | null>
  ) => Promise<string>
  stripSequencedStartupResumeArgv: <T extends Record<string, string> | undefined>(
    env: T,
    launch: CodexResumeLaunch
  ) => T
}

export type PtySpawnHostEnv = {
  codexResumeLaunch: CodexResumeLaunch
  launchCommand: string | undefined
  /** Environment before host injection; window commits report this snapshot. */
  baseEnv: Record<string, string> | undefined
  env: Record<string, string> | undefined
  selectedCodexHomePath: string | null
  codexResumeHomeSelected: boolean
  skipCodexHomeEnv: boolean
  stripInheritedOrcaCodexHome: boolean
  validateCodexResumeDispatch?: () => void
}

type PtySpawnHostEnvArgs = {
  launchAgent: TuiAgent | undefined
  command: string | undefined
  resumeProviderSession: AgentProviderSessionMetadata | undefined
  /** The lane's spawn env before Orca's host env. */
  env: Record<string, string> | undefined
  cwd: string | undefined
  shellOverride: string | undefined
  expectedWslDistro: string | null
  codexSelectionTarget: CodexAccountSelectionTarget
  /** An adopted stable pane launches nothing, so it gets no launch prep. */
  preAdopted: boolean
  /** Attach-only views never launch a new process. */
  attachOnlyView?: boolean
  /** A named-session request that may reattach to a live daemon PTY if it is still running. */
  reattachCandidate?: boolean
  isDaemonHostSpawn: boolean
  sessionId: string | undefined
  /** Only a launch whose caller named no session waits on a managed Codex login. */
  callerNamedSession: boolean
  /** A failed env build sweeps per-PTY state only for an id this request minted. */
  mintedSessionId: boolean
  /** An account-switch restart resumes onto the selected account; only the window has one. */
  resumeOnSelectedAccount: boolean
  /** Host accepts empty IDs without host env; window rejects them. */
  emptySessionIdSkipsHostEnv: boolean
  /** A restore no user act asked for (#35813): its prep must not start a stopped WSL distro. */
  wslPassiveRestore?: boolean
  requestedAgentTeamsPath: string | undefined
  provider: IPtyProvider
  deps: PtySpawnCodexResumeDeps & {
    runtime?: OrcaRuntimeService
    getSettings?: () => GlobalSettings | undefined
    getSelectedCodexHomePath?: GetSelectedCodexHomePath
  }
  mark?: (phase: string) => void
}

/**
 * Every spawn but a passive restore is a launch someone asked for, so its prep may start the WSL
 * distro it runs in. A passive restore's prep goes through the E9 gates and skips on a stopped one.
 */
export async function resolvePtySpawnHostEnv(args: PtySpawnHostEnvArgs): Promise<PtySpawnHostEnv> {
  const target = args.codexSelectionTarget
  return runAsWslLaunchUserAct(
    {
      isWsl: target.runtime === 'wsl',
      passiveRestore: args.wslPassiveRestore === true,
      distro: args.expectedWslDistro || target.wslDistro?.trim() || null
    },
    () => resolvePtySpawnHostEnvForAct(args)
  )
}

async function resolvePtySpawnHostEnvForAct(args: PtySpawnHostEnvArgs): Promise<PtySpawnHostEnv> {
  const { deps, codexSelectionTarget: target } = args
  const skipPrepCheck = shouldSkipCodexResumePrep(args)
  const skipResumePrep = skipPrepCheck instanceof Promise ? await skipPrepCheck : skipPrepCheck
  const codexResumePreparation = skipResumePrep
    ? null
    : deps.prepareCodexResumeHome({
        launchAgent: args.launchAgent,
        providerSession: args.resumeProviderSession,
        target,
        // Client-supplied CODEX_HOME can bypass host resume preparation.
        launchEnv: args.env,
        ...(args.resumeOnSelectedAccount ? { useSelectedAccount: true } : {})
      })
  const codexResumeLaunch = codexResumePreparation
    ? await deps.resolveCodexResumeLaunch(args.command, codexResumePreparation)
    : deps.noCodexResumeLaunch(args.preAdopted ? undefined : args.command)
  // Time provenance/hook repair, auth selection and env assembly separately to attribute their different costs.
  args.mark?.('codex_resume')
  const { codexResumeHome, command: launchCommand } = codexResumeLaunch
  const baseEnv = deps.stripSequencedStartupResumeArgv(args.env, codexResumeLaunch)
  const launchesCodex = args.launchAgent === 'codex'
  const pinnedCodexHome = await resolvePinnedCodexLaunchHome(args, baseEnv)
  const selectLaunchCodexHome = async (): Promise<string | null> =>
    (await deps.getSelectedCodexHomePath?.(target, baseEnv, { launchesCodex })) ?? null
  let selectedCodexHomePath = !(args.preAdopted || pinnedCodexHome)
    ? getCompatibleSelectedCodexHomePath(
        target,
        codexResumeHome
          ? await deps.reconcileSharedRuntimeResumeHome(codexResumeHome, async () =>
              getCompatibleSelectedCodexHomePath(target, await selectLaunchCodexHome())
            )
          : await selectLaunchCodexHome()
      )
    : pinnedCodexHome
  if (!pinnedCodexHome && !args.preAdopted && launchesCodex && !args.callerNamedSession) {
    const resolution = resolveCodexHomeAfterManagedAuthReadiness({
      selectedCodexHomePath,
      getSettings: () => deps.getSettings?.(),
      requiredCodexHomePath: codexResumeHome?.codexHomePath,
      target,
      resolveCurrent: async () =>
        getCompatibleSelectedCodexHomePath(target, await selectLaunchCodexHome()),
      resolveAfterUnavailable: async (unavailableManagedHomePath) =>
        getCompatibleSelectedCodexHomePath(
          target,
          (await deps.getSelectedCodexHomePath?.(target, baseEnv, {
            unavailableManagedHomePath,
            launchesCodex
          })) ?? null
        )
    })
    selectedCodexHomePath = resolution instanceof Promise ? await resolution : resolution
  }
  const validateCodexResumeDispatch = skipResumePrep
    ? undefined
    : bindCodexResumeDispatchValidator(codexResumeHome, selectedCodexHomePath)
  // Its pending check reads the home's state DB, which starts a stopped distro's UNC home (E9).
  if (
    launchesCodex &&
    selectedCodexHomePath &&
    !(await blockedWslDistroForPath(selectedCodexHomePath))
  ) {
    const { ensureCodexStateDbBackfillRecoveryStarted } =
      await import('../../../codex/history/index/codex-state-db-backfill-recovery')
    await ensureCodexStateDbBackfillRecoveryStarted(selectedCodexHomePath)
  }
  args.mark?.('codex_home')
  const isWsl = shouldSkipCodexHomeEnvForWindowsShell(args.shellOverride, args.cwd)
  const skipCodexHomeEnv = args.isDaemonHostSpawn && isWsl && !selectedCodexHomePath
  const ptySettings = args.isDaemonHostSpawn ? deps.getSettings?.() : undefined
  const hostEnv: PtySpawnHostEnv = {
    codexResumeLaunch,
    launchCommand,
    baseEnv,
    env: baseEnv,
    selectedCodexHomePath,
    codexResumeHomeSelected: Boolean(
      codexResumeHome && codexHomePathsEqual(selectedCodexHomePath, codexResumeHome.codexHomePath)
    ),
    skipCodexHomeEnv,
    stripInheritedOrcaCodexHome:
      args.isDaemonHostSpawn &&
      shouldStripInheritedOrcaCodexHome({
        target,
        selectedCodexHomePath,
        skipCodexHomeEnv,
        settings: ptySettings
      }),
    ...(validateCodexResumeDispatch ? { validateCodexResumeDispatch } : {})
  }
  const sessionId = args.sessionId
  if (
    !args.isDaemonHostSpawn ||
    args.preAdopted ||
    (args.emptySessionIdSkipsHostEnv && !sessionId)
  ) {
    return hostEnv
  }
  if (sessionId === undefined) {
    // Daemon spawns require an ID before environment preparation.
    throw new Error('Invariant violation: daemon spawn without sessionId')
  }
  // Session IDs reach filesystem paths; reject traversal before any writes.
  if (!isSafePtySessionId(sessionId, getAppEnvironment().getPath('userData'))) {
    throw new Error('Invalid PTY session id')
  }
  const wslDistro = target.runtime === 'wsl' ? args.expectedWslDistro : null
  // Preserve caller environment for reused renderer/split requests.
  const env = createPtyHostBaseEnv(baseEnv, isWsl || target.runtime === 'wsl')
  try {
    await inheritOmpLaunchEnvironment(env, { isWsl, launchAgent: args.launchAgent, launchCommand })
    await awaitWslAgentPluginGuestReadiness({
      settings: ptySettings,
      isWsl,
      distro: wslDistro,
      codexHomePath: selectedCodexHomePath,
      launchAgent: isTuiAgent(args.launchAgent) ? args.launchAgent : undefined,
      launchCommand
    })
    await getClaudeAgentViewService().readyForLaunch({
      settings: ptySettings,
      isWsl,
      launchAgent: args.launchAgent,
      launchCommand
    })
    const agentStatusHooksEnabled = isAgentStatusHooksEnabled(ptySettings)
    const claudeEnabled = isTuiAgentEnabled('claude', ptySettings?.disabledTuiAgents)
    const [agentsOnPath, wslHookRelay, claudeSideloadRefused, hasPairedRemoteClients] =
      await Promise.all([
        agentStatusHooksEnabled
          ? detectBareShellPluginAgentsOnPath(ptySettings)
          : Promise.resolve(undefined),
        isWsl && agentStatusHooksEnabled ? loadWslHookRelayManager() : Promise.resolve(null),
        agentStatusHooksEnabled && claudeEnabled
          ? isClaudeSideloadingRefused({
              configDir: readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', process.platform),
              env: { ...process.env, ...env },
              machineOnly: isWsl
            })
          : Promise.resolve(false),
        deps.runtime?.hasPairedRemoteClients?.() ?? Promise.resolve(false)
      ])
    await readPersistedWindowsPathSegmentsAsync()
    const userDataPath = getAppEnvironment().getPath('userData')
    buildPtyHostEnv(sessionId, env, {
      isPackaged: getAppEnvironment().isPackaged(),
      resourcesPath: process.resourcesPath,
      userDataPath,
      selectedCodexHomePath,
      skipCodexHomeEnv,
      wslHookRelay,
      stripInheritedOrcaCodexHome: hostEnv.stripInheritedOrcaCodexHome,
      launchCommand,
      launchAgent: isTuiAgent(args.launchAgent) ? args.launchAgent : undefined,
      shellPath: args.shellOverride,
      isWsl,
      wslDistro,
      agentStatusHooksEnabled,
      agentsOnPath,
      claudeSubagentNavigationEnabled: ptySettings?.claudeSubagentNavigationEnabled,
      claudeSideloadRefused,
      disabledTuiAgents: ptySettings?.disabledTuiAgents,
      networkProxySettings: ptySettings,
      routeBrowserOpensToClient: deps.runtime?.shouldRelayTerminalBrowserOpens?.(),
      hasPairedRemoteClients,
      hostAllowsOsc52Clipboard: ptySettings?.terminalAllowOsc52Clipboard !== false,
      deferGitConfigGuardToDaemon:
        args.provider.supportsGitCredentialGuardHost?.(sessionId) === true
    })
    stampWslOrchestrationCompatibilityHost(
      env,
      deps.runtime?.getOrchestrationCompatibilityHostId?.(),
      wslDistro
    )
    stampRuntimeSourceEnv(env, getRuntimeSourceStamp(deps.runtime, userDataPath))
    promoteAgentTeamsShimPath(env, args.requestedAgentTeamsPath)
    await applyGrantedLaunchLogin(env, getAppEnvironment().getPath('userData'))
    if (process.platform === 'win32' && env[SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV]) {
      // Why: same-protocol daemons from older builds don't add this WSLENV entry themselves.
      addWslEnvKeys(env, [SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV])
    }
  } catch (err) {
    // Host prep creates hook/extension state; only this request's minted ID is safe to sweep.
    if (args.mintedSessionId) {
      clearProviderPtyState(sessionId)
    }
    throw err
  }
  return { ...hostEnv, env }
}
