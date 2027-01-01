import { mkdir } from 'node:fs/promises'
import { customCliNamesCodexHome } from '../../../pty/host-env/custom-cli-hook-env'
import { pinManagedDataAccount } from '../../../managed-data-accounts/launch-environment'
import {
  VIBE_WORKTREE_MODEL_ENV,
  verifyVibeWorktreeSpawn
} from '../../../runtime/terminal/launch/mistral-vibe/vibe-worktree-startup'
import {
  managedDataProviderOf,
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID,
  VIBE_RESUME_FILE_ENV
} from '#shared/agent-launch/environment/managed-data-account-resume'
import { ptyHookSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { readPersistedWindowsPathSegmentsAsync } from '../../../pty/environment/windows-environment-path'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { stampRuntimeSourceEnv } from '#shared/remote-runtime/host-catalog/runtime-source-env'
import { SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { expandHomePrefix } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { isClaudeSideloadingRefused } from '../../../claude/configuration/claude-sideload-policy'
import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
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
  codexAccountOfLaunchHome,
  codexHomePathsEqual,
  getCompatibleSelectedCodexHomePath,
  resolveCodexHomeAfterManagedAuthReadiness,
  selectedCodexAccountId,
  shouldSkipCodexHomeEnvForWindowsShell,
  shouldStripInheritedOrcaCodexHome
} from '../../../pty/host-env/codex-home'
import {
  bindCodexResumeDispatchValidator,
  reattachesLivePty,
  shouldSkipCodexResumePrep
} from '../../../pty/host-env/codex-resume'
import { inheritOmpLaunchEnvironment } from '../../../pty/host-env/omp-launch-environment'
import { createPtyHostBaseEnv, promoteAgentTeamsShimPath } from '../../../pty/host-env/path'
import type { PtySpawnHostEnv, PtySpawnHostEnvArgs } from './spawn-host-env-types'
import { savedCodexRestoreAccount } from './spawn-account'
import { clearProviderPtyState } from '../provider/state-cleanup'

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

async function prepareDataAccount(args: PtySpawnHostEnvArgs, baseEnv: PtySpawnHostEnv['baseEnv']) {
  const { isRemote, preAdopted, codexSelectionTarget, resumeProviderSession } = args
  const provider = managedDataProviderOf(args.launchAgent)
  if (!provider || isRemote || preAdopted || codexSelectionTarget.runtime === 'wsl') {
    return { baseEnv }
  }
  baseEnv ??= {}
  if (args.attachOnlyView || (await reattachesLivePty(args))) {
    // If the process exits after this probe, never start one on another login.
    baseEnv[MANAGED_DATA_ACCOUNT_RESUME_ENV] = SYSTEM_DATA_ACCOUNT_RESUME_ID
    return { baseEnv, dataAccountAttachOnly: true }
  }
  const dataAccountId = pinManagedDataAccount(baseEnv, provider, Boolean(resumeProviderSession))
  return { baseEnv, dataAccountId }
}

export function prepareAgentEnv(
  env: Record<string, string>,
  target: PtySpawnHostEnvArgs['codexSelectionTarget']
): Record<string, string> {
  // A WSL agent has another home folder; ORCA_ values are prompts and commands, not paths.
  if (target.runtime === 'wsl') {
    return env
  }
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => [
      name,
      name.startsWith('ORCA_') ? value : expandHomePrefix(value)
    ])
  )
}

function customCodexProfileHome(args: PtySpawnHostEnvArgs): string | null {
  if (
    args.isRemote ||
    args.codexSelectionTarget.runtime !== 'host' ||
    args.launchAgent ||
    args.resumeProviderSession ||
    !args.env?.CODEX_HOME ||
    !customCliNamesCodexHome(args.env)
  ) {
    return null
  }
  return expandHomePrefix(args.env.CODEX_HOME)
}

async function prepareCustomCodexProfile(args: PtySpawnHostEnvArgs, home: string): Promise<void> {
  if (
    args.preAdopted ||
    args.attachOnlyView ||
    args.savedRestore ||
    !args.command?.trim() ||
    (await reattachesLivePty(args)) ||
    (await blockedWslDistroForPath(home))
  ) {
    return
  }
  // Codex refuses an explicit home that does not exist. Leave its contents to the CLI.
  await mkdir(home, { recursive: true, mode: 0o700 })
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
  let launchEnv =
    args.env && Object.hasOwn(args.env, VIBE_WORKTREE_MODEL_ENV) && !args.preAdopted
      ? await verifyVibeWorktreeSpawn(
          args.env,
          args.cwd,
          args.isRemote === true,
          target.runtime === 'wsl',
          args.signal
        )
      : args.env
  if (launchEnv && Object.hasOwn(launchEnv, VIBE_RESUME_FILE_ENV)) {
    const vibe =
      await import('../../../native-chat/transcript-history/mistral-vibe/vibe-history-stores')
    launchEnv = await vibe.resolveVibeHistoryResumeEnv(
      launchEnv,
      !args.preAdopted && !args.isRemote && target.runtime !== 'wsl',
      args.resumeProviderSession?.cwd ?? args.cwd
    )
  }
  const skipPrepCheck = shouldSkipCodexResumePrep(args)
  const skipResumePrep = skipPrepCheck instanceof Promise ? await skipPrepCheck : skipPrepCheck
  const codexResumePreparation = skipResumePrep
    ? null
    : deps.prepareCodexResumeHome({
        launchAgent: args.launchAgent,
        providerSession: args.resumeProviderSession,
        savedCodexAccountId: args.savedCodexAccountId,
        target,
        // Client-supplied CODEX_HOME can bypass host resume preparation.
        launchEnv,
        ...(args.resumeOnSelectedAccount ? { useSelectedAccount: true } : {})
      })
  const codexResumeLaunch = codexResumePreparation
    ? await deps.resolveCodexResumeLaunch(args.command, codexResumePreparation)
    : deps.noCodexResumeLaunch(args.preAdopted ? undefined : args.command)
  // Time provenance/hook repair, auth selection and env assembly separately to attribute their different costs.
  args.mark?.('codex_resume')
  const codexResumeHome = codexResumeLaunch.codexResumeHome
  const launchCommand = codexResumeLaunch.command
  const strippedEnv = deps.stripSequencedStartupResumeArgv(launchEnv, codexResumeLaunch)
  const expanded =
    strippedEnv && args.launchAgent ? prepareAgentEnv(strippedEnv, target) : strippedEnv
  const account = await prepareDataAccount(args, expanded)
  const { baseEnv } = account
  const launchesCodex = args.launchAgent === 'codex'
  const selectLaunchCodexHome = async (): Promise<string | null> =>
    (await deps.getSelectedCodexHomePath?.(target, baseEnv, { launchesCodex })) ?? null
  const selectedBefore = selectedCodexAccountId(deps.getSettings?.(), target)
  const profileHome = customCodexProfileHome(args)
  const useCodexAccount = !args.preAdopted && !profileHome
  let selectedCodexHomePath = useCodexAccount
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
  const codexResumeHomeSelected = Boolean(
    codexResumeHome && codexHomePathsEqual(selectedCodexHomePath, codexResumeHome.codexHomePath)
  )
  const codexLaunchAccount = !useCodexAccount
    ? null
    : codexAccountOfLaunchHome({
        launchCodexHomePath: selectedCodexHomePath,
        pinnedByResume: codexResumeHomeSelected,
        selectedBefore,
        target,
        settings: deps.getSettings?.()
      })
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
  const isWsl = shouldSkipCodexHomeEnvForWindowsShell(args.shellOverride, args.cwd)
  const skipCodexHomeEnv = args.isDaemonHostSpawn && isWsl && !selectedCodexHomePath
  const hooks = ptyHookSettings(args.isDaemonHostSpawn ? deps.getSettings : undefined, isWsl)
  const ptySettings = hooks.settings
  const hostEnv: PtySpawnHostEnv = {
    ...account,
    codexResumeLaunch,
    launchCommand,
    env: baseEnv,
    selectedCodexHomePath,
    codexLaunchAccount,
    codexResumeHomeSelected,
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
  if (args.savedRestore && hostEnv.codexResumeHomeSelected && target.runtime !== 'wsl') {
    codexResumeLaunch.restoredFromAccountId = savedCodexRestoreAccount(
      args.savedCodexAccountId,
      codexResumePreparation?.providerSession.transcriptPath
    )
  }
  const sessionId = daemonHostSessionId(args)
  if (profileHome && !isWsl && (!args.isDaemonHostSpawn || sessionId !== undefined)) {
    await prepareCustomCodexProfile(args, profileHome)
  }
  if (sessionId === undefined) {
    return hostEnv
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
    await buildPtyHostEnv(sessionId, env, {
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
