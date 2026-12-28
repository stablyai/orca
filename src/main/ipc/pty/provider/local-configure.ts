import { terminalHookLaunch } from '../../../agent-hooks/installation/managed-agent-hook-launch-reconcile'
import { captureAgentHookLaunch } from '../../../agent-hooks/installation/agent-hook-launch-state'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '#shared/agent-accounts/claude/claude-profile-routing'
import { ptyHookSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { readPersistedWindowsPathSegmentsAsync } from '../../../pty/environment/windows-environment-path'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { inheritOmpLaunchEnvironment } from '../../../pty/host-env/omp-launch-environment'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { isClaudeSideloadingRefused } from '../../../claude/configuration/claude-sideload-policy'
import { findWindowsPwshAsync } from '../../../providers/shell-launch/windows/powershell-launch-async'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { ptyWorktreeId } from '../../../providers/local-pty/local-pty-provider-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { LocalPtyProviderOptions } from '../../../providers/local-pty/local-pty-provider-types'
import { runAsWslLaunchUserAct } from '../../../wsl/discovery/wsl-background-exec-gate'
import {
  addOrcaWslInteropEnv,
  stampWslOrchestrationCompatibilityHost
} from '../../../pty/shell-startup/wsl-orca-env'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { buildPtyHostEnv } from '../../../pty/host-env/assembly'
import { stampRuntimeSourceEnv } from '../../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { getRuntimeSourceStamp } from '../../../runtime/hosts/platform-probe/host-descriptor'
import {
  getCompatibleSelectedCodexHomePath,
  shouldStripInheritedOrcaCodexHome
} from '../../../pty/host-env/codex-home'
import type { GetSelectedCodexHomePath } from '../../../pty/host-env/types'
import { isCurrentPtyExit, ptyOwnership } from '../../../providers/pty/ownership-state'
import { inProcessProvider } from './in-process'
import { clearProviderPtyState } from './state-cleanup'
import { visibleRendererPtys } from '../delivery/visibility-state'
import {
  awaitWslAgentPluginGuestReadiness,
  loadWslHookRelayManager
} from '../../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import { prepareAntigravityAccountForTerminalLaunch } from '../../../antigravity/accounts/native-account-launch'

export function configureLocalPtyProvider(args: {
  runtime?: OrcaRuntimeService
  getSettings?: () => GlobalSettings
  getSelectedCodexHomePath?: GetSelectedCodexHomePath
  trustedTerminalHandleEnv: Set<string>
  invalidateHiddenRendererPtyTail?: (id: string) => void
}): void {
  // Daemon providers assemble their own environment; configure only the in-process provider.
  const provider = inProcessProvider()
  if (!(provider instanceof LocalPtyProvider)) {
    return
  }
  const { runtime, getSettings, getSelectedCodexHomePath, trustedTerminalHandleEnv } = args
  const buildLocalSpawnEnv: NonNullable<LocalPtyProviderOptions['buildSpawnEnv']> = async (
    id,
    baseEnv,
    ctx
  ) => {
    if (!ctx?.antigravityAccountPrepared) {
      await prepareAntigravityAccountForTerminalLaunch({
        launchAgent: ctx?.launchAgent,
        command: ctx?.command,
        isWsl: ctx?.isWsl,
        env: baseEnv,
        envIsComplete: true
      })
    }
    const codexSelectionTarget: CodexAccountSelectionTarget =
      ctx?.isWsl === true
        ? { runtime: 'wsl', wslDistro: ctx.wslDistro ?? null }
        : { runtime: 'host' }
    const hookLaunch = terminalHookLaunch(
      ctx?.launchAgent,
      ctx?.command,
      baseEnv,
      ctx?.isWsl ? 'wsl.exe' : ctx?.shellPath,
      getSettings
    )
    const hookAgent = hookLaunch?.agent
    const isWsl = ctx?.isWsl === true
    const isCurrent = isWsl && hookAgent ? captureAgentHookLaunch(hookAgent, true) : undefined
    let installedCodexHome: string | undefined
    const selectedCodexHomePath = getCompatibleSelectedCodexHomePath(
      codexSelectionTarget,
      ctx?.codexHomePathOverride
        ? ctx.codexHomePathOverride.value
        : ((await getSelectedCodexHomePath?.(codexSelectionTarget, baseEnv, {
            launchesCodex: hookAgent === 'codex' && hookLaunch?.codexHome === undefined,
            onWslHooksInstalled: (home) => {
              installedCodexHome = home
            }
          })) ?? null)
    )
    const skipCodexHomeEnv = ctx?.isWsl === true && !selectedCodexHomePath
    const hooks = ptyHookSettings(getSettings, isWsl, hookAgent)
    const ptySettings = hooks.settings
    const existingOmpExtension = await inheritOmpLaunchEnvironment(baseEnv, {
      reuseOmpStatus: hooks.reuseOmpStatus,
      shellPath: ctx?.shellPath,
      explicitEnv: ctx?.explicitEnv,
      isWsl: ctx?.isWsl,
      launchAgent: ctx?.launchAgent,
      launchCommand: ctx?.command
    })
    // A home override comes from spawn preflight, which already prepared the guest.
    if (isWsl && hookAgent && !ctx?.codexHomePathOverride) {
      await awaitWslAgentPluginGuestReadiness({
        settings: ptySettings,
        isCurrent,
        isWsl,
        distro: ctx?.wslDistro,
        claudeProfileHome: baseEnv[CLAUDE_INJECTED_CONFIG_DIR_ENV],
        hermesProfile: hookLaunch?.hermesProfile,
        codexHomePin: hookLaunch?.codexHome,
        codexHomePath: selectedCodexHomePath,
        installedCodexHome,
        launchAgent: hookAgent
      })
    }
    if (!ctx?.codexHomePathOverride) {
      await getClaudeAgentViewService().readyForLaunch({
        settings: ptySettings,
        isWsl: ctx?.isWsl,
        launchAgent: hookAgent
      })
    }
    const { enabled: agentStatusHooksEnabled, claudeEnabled } = hooks
    const [wslHookRelay, claudeSideloadRefused, hasPairedRemoteClients] = await Promise.all([
      ctx?.isWsl === true && agentStatusHooksEnabled
        ? loadWslHookRelayManager()
        : Promise.resolve(null),
      agentStatusHooksEnabled && claudeEnabled
        ? isClaudeSideloadingRefused({
            configDir: readEnvironmentVariable(baseEnv, 'CLAUDE_CONFIG_DIR', process.platform),
            env: { ...process.env, ...baseEnv },
            machineOnly: ctx?.isWsl === true
          })
        : Promise.resolve(false),
      runtime?.hasPairedRemoteClients?.() ?? Promise.resolve(false)
    ])
    await readPersistedWindowsPathSegmentsAsync()
    const env = buildPtyHostEnv(id, baseEnv, {
      isPackaged: getAppEnvironment().isPackaged(),
      resourcesPath: process.resourcesPath,
      userDataPath: getAppEnvironment().getPath('userData'),
      selectedCodexHomePath,
      skipCodexHomeEnv,
      wslHookRelay,
      stripInheritedOrcaCodexHome: shouldStripInheritedOrcaCodexHome({
        target: codexSelectionTarget,
        selectedCodexHomePath,
        skipCodexHomeEnv,
        settings: ptySettings
      }),
      launchCommand: ctx?.command,
      launchAgent: ctx?.launchAgent,
      shellPath: ctx?.shellPath,
      isWsl: ctx?.isWsl,
      wslDistro: ctx?.wslDistro ?? null,
      existingOmpExtension,
      ...hooks.options(),
      claudeSubagentNavigationEnabled: ptySettings?.claudeSubagentNavigationEnabled,
      claudeSideloadRefused,
      networkProxySettings: ptySettings,
      explicitEnv: ctx?.explicitEnv,
      routeBrowserOpensToClient: runtime?.shouldRelayTerminalBrowserOpens?.(),
      hasPairedRemoteClients,
      hostAllowsOsc52Clipboard: ptySettings?.terminalAllowOsc52Clipboard !== false
    })
    // Supply terminal identity at process start so agents can address orchestration without another RPC.
    const requestedHandle = baseEnv.ORCA_TERMINAL_HANDLE
    const preAllocatedHandle =
      requestedHandle && trustedTerminalHandleEnv.has(requestedHandle)
        ? requestedHandle
        : runtime?.preAllocateHandleForPty(id)
    if (requestedHandle && requestedHandle !== preAllocatedHandle) {
      delete env.ORCA_TERMINAL_HANDLE
    }
    if (preAllocatedHandle) {
      env.ORCA_TERMINAL_HANDLE = preAllocatedHandle
    }
    stampWslOrchestrationCompatibilityHost(
      env,
      runtime?.getOrchestrationCompatibilityHostId?.(),
      ctx?.isWsl === true ? ctx.wslDistro : null
    )
    stampRuntimeSourceEnv(
      env,
      getRuntimeSourceStamp(runtime, getAppEnvironment().getPath('userData'))
    )
    if (ctx?.isWsl === true) {
      addOrcaWslInteropEnv(env)
    }
    return env
  }
  provider.configure({
    isHistoryEnabled: () => getSettings?.()?.terminalScopeHistoryByWorktree ?? true,
    getWindowsShell: () => getSettings?.()?.terminalWindowsShell,
    getDefaultShell: () => getSettings?.()?.terminalDefaultShell,
    getWindowsPowerShellImplementation: () =>
      getSettings ? (getSettings()?.terminalWindowsPowerShellImplementation ?? 'auto') : undefined,
    findPwsh: () => findWindowsPwshAsync(),
    // Daemon-off launches build their env here: the same user-act rule as the daemon path.
    buildSpawnEnv: (id, baseEnv, ctx) =>
      runAsWslLaunchUserAct(
        {
          isWsl: ctx?.isWsl === true,
          passiveRestore: ctx?.wslPassiveRestore === true,
          distro: ctx?.wslDistro
        },
        async () => buildLocalSpawnEnv(id, baseEnv, ctx)
      ),
    onSpawned: (id, incarnationId) => {
      const worktreeId = ptyWorktreeId.get(id)
      if (worktreeId) {
        runtime?.windowOwnership?.bindPty(
          id,
          workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, worktreeId)
        )
      }
      runtime?.parts.registry.onPtySpawned(id, incarnationId)
    },
    onExit: (id, code, incarnationId, cause) => {
      if (!isCurrentPtyExit({ id, incarnationId })) {
        return
      }
      const viewShown = visibleRendererPtys.has(id)
      // Flush any withheld hidden-drop marker before teardown wipes drop memory so kept panes still restore final output.
      args.invalidateHiddenRendererPtyTail?.(id)
      clearProviderPtyState(id, { exitProven: true })
      ptyOwnership.delete(id)
      runtime?.parts.exits.onPtyExit(id, code, incarnationId, {
        providerExitObserved: true,
        ...(viewShown ? { viewShown } : {}),
        ...(cause ? { cause } : {})
      })
    },
    onData: (id, data, timestamp, sequenceChars, transformed) =>
      runtime?.parts.ingestion.onPtyData(
        id,
        data,
        timestamp,
        sequenceChars ?? data.length,
        transformed
      )
  })
}
