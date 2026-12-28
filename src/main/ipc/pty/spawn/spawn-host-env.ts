import {
  canLiftChatHookHold,
  prepareLocalHookChoice
} from '../../../agent-hooks/installation/first-cli-launch-hook-notice'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '#shared/agent-accounts/claude/claude-profile-routing'
import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { captureAgentHookLaunch } from '../../../agent-hooks/installation/agent-hook-launch-state'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  reconcileManagedAgentHooksForLaunch,
  terminalHookLaunch
} from '../../../agent-hooks/installation/managed-agent-hook-launch-reconcile'
import {
  agentHookHostSettings,
  ptyHookSettings
} from '../../../agent-hooks/installation/agent-hook-host-settings'
import { readPersistedWindowsPathSegmentsAsync } from '../../../pty/environment/windows-environment-path'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { stampRuntimeSourceEnv } from '../../../../shared/remote-runtime/host-catalog/runtime-source-env'
import {
  isSequencedAgentStartup,
  SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV
} from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { awaitWslAgentPluginGuestReadiness } from '../../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import { isSafePtySessionId } from '../../../daemon/sessions/pty-session-id'
import { stampWslOrchestrationCompatibilityHost } from '../../../pty/shell-startup/wsl-orca-env'
import { getRuntimeSourceStamp } from '../../../runtime/hosts/platform-probe/host-descriptor'
import { buildPtyHostEnv, preparePtyHookEnv } from '../../../pty/host-env/assembly'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { runAsWslLaunchUserAct } from '../../../wsl/discovery/wsl-background-exec-gate'
import {
  CODEX_HOME_ENV_KEYS,
  codexHomePathsEqual,
  getCompatibleSelectedCodexHomePath,
  resolveCodexHomeAfterManagedAuthReadiness,
  shouldSkipCodexHomeEnvForWindowsShell,
  shouldStripInheritedOrcaCodexHome
} from '../../../pty/host-env/codex-home'
import { bindCodexResumeDispatchValidator, isPtyReattach } from '../../../pty/host-env/codex-resume'
import { inheritOmpLaunchEnvironment } from '../../../pty/host-env/omp-launch-environment'
import { isClaudeLaunchCommand } from '../../../pty/host-env/fresh-spawn-routing'
import { createPtyHostBaseEnv, promoteAgentTeamsShimPath } from '../../../pty/host-env/path'
import type { PtySpawnHostEnv, PtySpawnHostEnvArgs } from './spawn-host-env-types'
import { clearProviderPtyState } from '../provider/state-cleanup'

// An account switch can prepare a resume home before normal spawn preflight.
export function captureCodexRestartHooks(
  getSettings: PtySpawnHostEnvArgs['deps']['getSettings'],
  command: string | undefined,
  env: NodeJS.ProcessEnv | undefined,
  shellOverride?: string
): (() => boolean) | undefined {
  const settings = agentHookHostSettings(getSettings?.(), false)
  return settings &&
    isAgentStatusHooksEnabledForAgent(settings, 'codex') &&
    terminalHookLaunch('codex', command, env, shellOverride, getSettings)?.agent === 'codex'
    ? captureAgentHookLaunch('codex')
    : undefined
}

export function isClaudePtyLaunch(
  {
    command,
    launchAgent,
    env
  }: Partial<Pick<PtySpawnHostEnvArgs, 'command' | 'launchAgent' | 'env'>>,
  target: PtySpawnHostEnvArgs['codexSelectionTarget'],
  getSettings: PtySpawnHostEnvArgs['deps']['getSettings']
): boolean {
  if (isClaudeLaunchCommand(command)) {
    return true
  }
  // The WSL relay needs the routed profile even when a setup gate or wrapper hides Claude.
  return (
    target.runtime === 'wsl' &&
    (launchAgent === 'claude' || launchAgent === 'claude-agent-teams') &&
    !!terminalHookLaunch(launchAgent, command, env, 'wsl.exe', getSettings)
  )
}

/**
 * Every spawn but a passive restore is a launch someone asked for, so its prep may start the WSL
 * distro it runs in. A passive restore's prep goes through the background gates and skips on a stopped one.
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

function daemonHostSessionId(args: PtySpawnHostEnvArgs): string | undefined {
  const sessionId = args.sessionId
  if (
    !args.isDaemonHostSpawn ||
    args.preAdopted ||
    (args.emptySessionIdSkipsHostEnv && !sessionId)
  ) {
    return undefined
  }
  if (sessionId === undefined) {
    // Daemon spawns require an ID before environment preparation.
    throw new Error('Invariant violation: daemon spawn without sessionId')
  }
  // Session IDs reach filesystem paths; reject traversal before any writes.
  if (!isSafePtySessionId(sessionId, getAppEnvironment().getPath('userData'))) {
    throw new Error('Invalid PTY session id')
  }
  return sessionId
}

async function resolvePtySpawnHostEnvForAct(args: PtySpawnHostEnvArgs): Promise<PtySpawnHostEnv> {
  const { deps, codexSelectionTarget: target } = args
  const sessionId = daemonHostSessionId(args)
  const isWsl =
    target.runtime === 'wsl' || shouldSkipCodexHomeEnvForWindowsShell(args.shellOverride, args.cwd)
  const hookLaunch =
    args.isDaemonHostSpawn && !sessionId
      ? undefined
      : terminalHookLaunch(
          args.launchAgent,
          args.command,
          args.env,
          isWsl ? 'wsl.exe' : args.shellOverride,
          deps.getSettings
        )
  const agent = hookLaunch?.agent
  const isCurrent = agent && captureAgentHookLaunch(agent, isWsl)
  const initial = agent && agentHookHostSettings(deps.getSettings?.(), isWsl)
  const sequenced = !!agent && isSequencedAgentStartup(args.command, args.env)
  // A later grant cannot authorize a request still probing for a live session.
  const eligible =
    !!agent &&
    (!!pendingAgentHookBirthProof() ||
      isAgentStatusHooksEnabledForAgent(initial, agent) ||
      (!isWsl && !sequenced && canLiftChatHookHold(initial, agent)))
  const reattach = (agent || args.launchAgent === 'codex') && isPtyReattach(args)
  const attaching = reattach instanceof Promise ? await reattach : reattach
  let hookAgent = attaching ? undefined : agent
  // A headless command or an unfamiliar wrapper still needs the right account and resume guard.
  const launchesCodex = args.launchAgent === 'codex' && !attaching
  if (hookAgent && !isWsl) {
    await pendingAgentHookBirthProof()
    // Workspace setup can fail or time out. Only a direct terminal launch lifts Chat's automatic hold.
    if (!sequenced && eligible && isCurrent?.()) {
      await prepareLocalHookChoice(hookAgent)
    } else if (sequenced && deps.getSettings?.()?.agentStatusHooksEnabled === false) {
      hookAgent = undefined
    }
  }
  const hookEnabled = () =>
    !!hookAgent &&
    isAgentStatusHooksEnabledForAgent(agentHookHostSettings(deps.getSettings?.(), isWsl), hookAgent)
  const enabledAtLaunch = eligible && hookEnabled()
  // Keep disabled-home cleanup, but never grant hooks during a resume or an auth retry.
  const prepareCodexHooks = () =>
    hookAgent === 'codex' && !!isCurrent?.() && (enabledAtLaunch || !hookEnabled())
  const skipResumePrep = !launchesCodex || !args.resumeProviderSession
  const codexResumePreparation = skipResumePrep
    ? null
    : deps.prepareCodexResumeHome({
        launchAgent: args.launchAgent,
        providerSession: args.resumeProviderSession,
        canPrepareStatusHooks: hookAgent === 'codex' && enabledAtLaunch ? isCurrent : undefined,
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
  // A fork can pin its own CODEX_HOME or clear both home variables to use the system account.
  let pin: string | null | undefined
  if (hookAgent === 'codex' && !args.resumeProviderSession) {
    pin = hookLaunch?.codexHome
    if (pin === undefined && CODEX_HOME_ENV_KEYS.every((key) => args.envToDelete?.includes(key))) {
      pin = null
    }
  }
  let installedCodexHome: string | undefined
  const selectLaunchCodexHome = async (
    unavailableManagedHomePath?: string
  ): Promise<string | null> =>
    (await deps.getSelectedCodexHomePath?.(target, baseEnv, {
      launchesCodex: pin === undefined && prepareCodexHooks(),
      unavailableManagedHomePath,
      onWslHooksInstalled: (home) => {
        installedCodexHome = home
      }
    })) ?? null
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
        getCompatibleSelectedCodexHomePath(target, await selectLaunchCodexHome()),
      resolveAfterUnavailable: async (home) =>
        getCompatibleSelectedCodexHomePath(target, await selectLaunchCodexHome(home))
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
  if (!enabledAtLaunch || !isCurrent?.()) {
    hookAgent = undefined
  }
  if (hookAgent && !isWsl) {
    if (pin !== undefined) {
      const { preparePinnedCodexTerminalHooks } =
        await import('../../../codex/history/resume/codex-pinned-launch-home-preparation')
      await preparePinnedCodexTerminalHooks(pin, () => !!isCurrent?.() && hookEnabled())
    }
    await Promise.all([
      deps.getSettings &&
        reconcileManagedAgentHooksForLaunch(deps.getSettings, hookAgent, hookLaunch?.hermesProfile),
      (hookAgent === 'claude' || hookAgent === 'claude-agent-teams') &&
        getClaudeAgentViewService().readyForLaunch({
          settings: deps.getSettings?.(),
          launchAgent: hookAgent
        })
    ])
  }
  const skipCodexHomeEnv = args.isDaemonHostSpawn && isWsl && !selectedCodexHomePath
  const hooks = ptyHookSettings(
    args.isDaemonHostSpawn || isWsl ? deps.getSettings : undefined,
    isWsl,
    hookAgent,
    agent || attaching || args.preAdopted
      ? undefined
      : { launchAgent: args.launchAgent, command: launchCommand },
    isCurrent
  )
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
  if (!args.isDaemonHostSpawn) {
    hostEnv.isHookLaunchCurrent = (candidate, guest) =>
      candidate === hookAgent && guest === isWsl && !!isCurrent?.()
  }
  const wslDistro = target.runtime === 'wsl' ? args.expectedWslDistro : null
  if (isWsl && hookAgent) {
    await awaitWslAgentPluginGuestReadiness({
      settings: ptySettings,
      isCurrent,
      isWsl,
      distro: wslDistro,
      claudeProfileHome: baseEnv?.[CLAUDE_INJECTED_CONFIG_DIR_ENV],
      hermesProfile: hookLaunch?.hermesProfile,
      codexHomePin: pin,
      codexHomePath: selectedCodexHomePath,
      installedCodexHome,
      launchAgent: hookAgent
    })
  }
  if (!sessionId) {
    return hostEnv
  }
  // Preserve caller environment for reused renderer/split requests.
  const env = createPtyHostBaseEnv(baseEnv, isWsl)
  try {
    const existingOmpExtension = await inheritOmpLaunchEnvironment(env, {
      isWsl,
      launchAgent: args.launchAgent ?? hookAgent,
      launchCommand,
      reuseOmpStatus: hooks.reuseHook('omp')
    })
    const [plugins, hasPairedRemoteClients] = await Promise.all([
      preparePtyHookEnv(env, hooks, isWsl, wslDistro ?? null),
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
      ...plugins,
      stripInheritedOrcaCodexHome: hostEnv.stripInheritedOrcaCodexHome,
      launchCommand,
      launchAgent: isTuiAgent(args.launchAgent) ? args.launchAgent : undefined,
      shellPath: args.shellOverride,
      isWsl,
      wslDistro,
      existingOmpExtension,
      ...hooks.options(),
      // A disabled command-only launch still needs to silence the other OpenCode plugin.
      ...((agent === 'opencode' || agent === 'opencode2') && { hookAgent: agent }),
      claudeSubagentNavigationEnabled: ptySettings?.claudeSubagentNavigationEnabled,
      networkProxySettings: ptySettings,
      explicitEnv: baseEnv,
      routeBrowserOpensToClient: deps.runtime?.shouldRelayTerminalBrowserOpens?.(),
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
    stampRuntimeSourceEnv(env, getRuntimeSourceStamp(deps.runtime, userDataPath))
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
