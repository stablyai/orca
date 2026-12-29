import { ptyHookSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { readPersistedWindowsPathSegmentsAsync } from '../../../pty/environment/windows-environment-path'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { stampRuntimeSourceEnv } from '../../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { isClaudeSideloadingRefused } from '../../../claude/configuration/claude-sideload-policy'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import {
  awaitWslAgentPluginGuestReadiness,
  loadWslHookRelayManager
} from '../../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import { isSafePtySessionId } from '../../../daemon/sessions/pty-session-id'
import { stampWslOrchestrationCompatibilityHost } from '../../../pty/shell-startup/wsl-orca-env'
import { getRuntimeSourceStamp } from '../../../runtime/hosts/platform-probe/host-descriptor'
import { buildPtyHostEnv } from '../../../pty/host-env/assembly'
import { detectBareShellPluginAgentsOnPath } from '../../../agent-hooks/installation/bare-shell-plugin-agent-presence'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { runAsWslLaunchUserAct } from '../../../wsl/discovery/wsl-background-exec-gate'
import {
  codexHomePathsEqual,
  getCompatibleSelectedCodexHomePath,
  resolveCodexHomeAfterManagedAuthReadiness,
  shouldSkipCodexHomeEnvForWindowsShell,
  shouldStripInheritedOrcaCodexHome
} from '../../../pty/host-env/codex-home'
import {
  bindCodexResumeDispatchValidator,
  shouldSkipCodexResumePrep
} from '../../../pty/host-env/codex-resume'
import { inheritOmpLaunchEnvironment } from '../../../pty/host-env/omp-launch-environment'
import { createPtyHostBaseEnv, promoteAgentTeamsShimPath } from '../../../pty/host-env/path'
import { withPolytokenWslRelayLaunch } from '../../../pty/host-env/polytoken-relay-launch'
import type { PtySpawnHostEnv, PtySpawnHostEnvArgs } from './spawn-host-env-types'
import { clearProviderPtyState } from '../provider/state-cleanup'

async function isLiveReattachCandidate(args: PtySpawnHostEnvArgs): Promise<boolean> {
  if (!args.reattachCandidate || !args.sessionId) {
    return false
  }
  if (args.provider.hasPty?.(args.sessionId) === true) {
    return true
  }
  const probe = args.provider.probePtyLiveness?.(args.sessionId)
  return probe
    ? await probe.then(
        (live) => live === true,
        () => false
      )
    : false
}

/**
 * Every spawn but a passive restore is a launch someone asked for, so its prep may start the WSL
 * distro it runs in. A passive restore's prep goes through the background gates and skips on a stopped one.
 */
export async function resolvePtySpawnHostEnv(args: PtySpawnHostEnvArgs): Promise<PtySpawnHostEnv> {
  const target = args.codexSelectionTarget
  const isWsl = shouldSkipCodexHomeEnvForWindowsShell(args.shellOverride, args.cwd)
  return runAsWslLaunchUserAct(
    {
      isWsl: target.runtime === 'wsl',
      passiveRestore: args.wslPassiveRestore === true,
      distro: args.expectedWslDistro || target.wslDistro?.trim() || null
    },
    () =>
      withPolytokenWslRelayLaunch(
        {
          enabled: isWsl && args.isDaemonHostSpawn && !args.preAdopted && !args.attachOnlyView,
          ptyId: args.sessionId,
          launchAgent: args.launchAgent,
          env: args.env,
          isValidPtyId: (id) => isSafePtySessionId(id, getAppEnvironment().getPath('userData')),
          isLiveReattach: () => isLiveReattachCandidate(args)
        },
        (launchSignal) => resolvePtySpawnHostEnvForAct(args, launchSignal)
      )
  )
}

async function resolvePtySpawnHostEnvForAct(
  args: PtySpawnHostEnvArgs,
  launchSignal?: AbortSignal
): Promise<PtySpawnHostEnv> {
  const { deps, codexSelectionTarget: target } = args
  const isWsl = shouldSkipCodexHomeEnvForWindowsShell(args.shellOverride, args.cwd)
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
  const codexResumeHome = codexResumeLaunch.codexResumeHome
  const launchCommand = codexResumeLaunch.command
  const baseEnv = deps.stripSequencedStartupResumeArgv(args.env, codexResumeLaunch)
  const launchesCodex = args.launchAgent === 'codex'
  const selectLaunchCodexHome = async (): Promise<string | null> =>
    (await deps.getSelectedCodexHomePath?.(target, baseEnv, { launchesCodex })) ?? null
  let selectedCodexHomePath = !args.preAdopted
    ? getCompatibleSelectedCodexHomePath(
        target,
        codexResumeHome
          ? await deps.reconcileSharedRuntimeResumeHome(codexResumeHome, async () =>
              getCompatibleSelectedCodexHomePath(target, await selectLaunchCodexHome())
            )
          : await selectLaunchCodexHome()
      )
    : null
  if (!args.preAdopted && launchesCodex && !args.callerNamedSession) {
    const resolution = resolveCodexHomeAfterManagedAuthReadiness({
      selectedCodexHomePath,
      getSettings: () => deps.getSettings?.(),
      requiredCodexHomePath: codexResumeHome?.codexHomePath,
      target,
      resolveCurrent: async () =>
        getCompatibleSelectedCodexHomePath(
          target,
          (await deps.getSelectedCodexHomePath?.(target, baseEnv, { launchesCodex })) ?? null
        ),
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
  // Its pending check reads the home's state DB, which starts a stopped distro's UNC home.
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
  const skipCodexHomeEnv = args.isDaemonHostSpawn && isWsl && !selectedCodexHomePath
  const hooks = ptyHookSettings(args.isDaemonHostSpawn ? deps.getSettings : undefined, isWsl)
  const ptySettings = hooks.settings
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
      launchEnv: baseEnv,
      launchSignal,
      launchAgent: isTuiAgent(args.launchAgent) ? args.launchAgent : undefined,
      launchCommand
    })
    await getClaudeAgentViewService().readyForLaunch({
      awaitingHookDecision: hooks.awaitingHookDecision,
      settings: ptySettings,
      isWsl,
      launchAgent: args.launchAgent,
      launchCommand
    })
    const { enabled: agentStatusHooksEnabled, claudeEnabled } = hooks
    const [agentsOnPath, wslHookRelay, claudeSideloadRefused, hasPairedRemoteClients] =
      await Promise.all([
        agentStatusHooksEnabled
          ? detectBareShellPluginAgentsOnPath(
              ptySettings,
              args.launchAgent || launchCommand?.trim() ? undefined : hooks.pluginFiles
            )
          : Promise.resolve(undefined),
        isWsl && agentStatusHooksEnabled ? loadWslHookRelayManager() : Promise.resolve(null),
        agentStatusHooksEnabled && claudeEnabled
          ? isClaudeSideloadingRefused({
              configDir: readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', process.platform),
              env: { ...process.env, ...env },
              machineOnly: isWsl
            })
          : Promise.resolve(false),
        deps.runtime?.parts.host.hasPairedRemoteClients() ?? Promise.resolve(false)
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
      ...hooks.options(),
      agentsOnPath,
      claudeSubagentNavigationEnabled: ptySettings?.claudeSubagentNavigationEnabled,
      claudeSideloadRefused,
      networkProxySettings: ptySettings,
      explicitEnv: baseEnv,
      routeBrowserOpensToClient: deps.runtime?.parts.host.shouldRelayTerminalBrowserOpens(),
      hasPairedRemoteClients,
      hostAllowsOsc52Clipboard: ptySettings?.terminalAllowOsc52Clipboard !== false,
      deferGitConfigGuardToDaemon:
        args.provider.supportsGitCredentialGuardHost?.(sessionId) === true
    })
    stampWslOrchestrationCompatibilityHost(
      env,
      deps.runtime?.parts.orchestration.getOrchestrationCompatibilityHostId(),
      wslDistro
    )
    stampRuntimeSourceEnv(env, getRuntimeSourceStamp(deps.runtime?.parts.host, userDataPath))
    promoteAgentTeamsShimPath(env, args.requestedAgentTeamsPath)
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
