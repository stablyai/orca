import { readPersistedWindowsPathSegmentsAsync } from '../../../pty/environment/windows-environment-path'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { inheritOmpLaunchEnvironment } from '../host-env/omp-launch-environment'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { isAgentStatusHooksEnabled } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isAgentHookWriteAllowed } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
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
import { buildPtyHostEnv } from '../host-env/assembly'
import { detectBareShellPluginAgentsOnPath } from '../../../agent-hooks/installation/bare-shell-plugin-agent-presence'
import { waitForPendingPluginHookInstalls } from '../../../agent-hooks/installation/plugin-agent-hook-install'
import { stampRuntimeSourceEnv } from '../../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { getRuntimeSourceStamp } from '../../../runtime/hosts/platform-probe/host-descriptor'
import {
  getCompatibleSelectedCodexHomePath,
  shouldStripInheritedOrcaCodexHome
} from '../host-env/codex-home'
import type { GetSelectedCodexHomePath } from '../host-env/types'
import { isCurrentPtyExit, ptyOwnership } from './ownership-state'
import { localProvider } from './registry'
import { clearProviderPtyState } from './state-cleanup'
import { visibleRendererPtys } from '../delivery/visibility-state'
import {
  awaitWslAgentPluginGuestReadiness,
  loadWslHookRelayManager
} from '../../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import { prepareAntigravityAccountForTerminalLaunch } from '../../../antigravity/native-account-launch'

export function configureLocalPtyProvider(args: {
  runtime?: OrcaRuntimeService
  getSettings?: () => GlobalSettings
  getSelectedCodexHomePath?: GetSelectedCodexHomePath
  trustedTerminalHandleEnv: Set<string>
  invalidateHiddenRendererPtyTail?: (id: string) => void
}): void {
  // Daemon providers assemble their own environment; configure only the in-process provider.
  if (!(localProvider instanceof LocalPtyProvider)) {
    return
  }
  const { runtime, getSettings, getSelectedCodexHomePath, trustedTerminalHandleEnv } = args
  const buildLocalSpawnEnv: NonNullable<LocalPtyProviderOptions['buildSpawnEnv']> = async (
    id,
    baseEnv,
    ctx
  ) => {
    const isWsl = ctx?.isWsl === true
    if (!isWsl) {
      const birthProof = pendingAgentHookBirthProof()
      if (birthProof) {
        await birthProof
      }
    }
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
    const selectedCodexHomePath = getCompatibleSelectedCodexHomePath(
      codexSelectionTarget,
      ctx?.codexHomePathOverride
        ? ctx.codexHomePathOverride.value
        : ((await getSelectedCodexHomePath?.(codexSelectionTarget, baseEnv)) ?? null)
    )
    const skipCodexHomeEnv = ctx?.isWsl === true && !selectedCodexHomePath
    const ptySettings = getSettings?.()
    await inheritOmpLaunchEnvironment(baseEnv, {
      shellPath: ctx?.shellPath,
      explicitEnv: ctx?.explicitEnv,
      isWsl: ctx?.isWsl,
      launchAgent: ctx?.launchAgent,
      launchCommand: ctx?.command
    })
    await awaitWslAgentPluginGuestReadiness({
      settings: ptySettings,
      isWsl: ctx?.isWsl === true,
      distro: ctx?.wslDistro,
      codexHomePath: selectedCodexHomePath,
      launchAgent: ctx?.launchAgent,
      launchCommand: ctx?.command
    })
    await getClaudeAgentViewService().readyForLaunch({
      settings: ptySettings,
      isWsl: ctx?.isWsl,
      launchAgent: ctx?.launchAgent,
      launchCommand: ctx?.command
    })
    const agentStatusHooksEnabled = isAgentStatusHooksEnabled(ptySettings)
    const claudeEnabled = isTuiAgentEnabled('claude', ptySettings?.disabledTuiAgents)
    const claudeHooksAllowed = isWsl || isAgentHookWriteAllowed(ptySettings, 'claude')
    const [agentsOnPath, wslHookRelay, claudeSideloadRefused, hasPairedRemoteClients] =
      await Promise.all([
        agentStatusHooksEnabled
          ? detectBareShellPluginAgentsOnPath(ptySettings, { isWsl })
          : Promise.resolve(undefined),
        isWsl && agentStatusHooksEnabled ? loadWslHookRelayManager() : Promise.resolve(null),
        agentStatusHooksEnabled && claudeEnabled && claudeHooksAllowed
          ? isClaudeSideloadingRefused({
              configDir: readEnvironmentVariable(baseEnv, 'CLAUDE_CONFIG_DIR', process.platform),
              env: { ...process.env, ...baseEnv },
              machineOnly: isWsl
            })
          : Promise.resolve(false),
        runtime?.hasPairedRemoteClients?.() ?? Promise.resolve(false)
      ])
    await readPersistedWindowsPathSegmentsAsync()
    if (!isWsl && agentStatusHooksEnabled) {
      await waitForPendingPluginHookInstalls()
    }
    const isHookWriteAllowed = getSettings
      ? (agent: string) =>
          !pendingAgentHookBirthProof() && isAgentHookWriteAllowed(getSettings(), agent)
      : undefined
    const env = buildPtyHostEnv(
      id,
      baseEnv,
      {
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
        agentStatusHooksEnabled,
        agentsOnPath,
        claudeSubagentNavigationEnabled: ptySettings?.claudeSubagentNavigationEnabled,
        claudeSideloadRefused,
        disabledTuiAgents: ptySettings?.disabledTuiAgents,
        networkProxySettings: ptySettings,
        routeBrowserOpensToClient: runtime?.shouldRelayTerminalBrowserOpens?.(),
        hasPairedRemoteClients,
        hostAllowsOsc52Clipboard: ptySettings?.terminalAllowOsc52Clipboard !== false
      },
      isHookWriteAllowed
    )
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
  localProvider.configure({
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
      runtime?.onPtySpawned(id, incarnationId)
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
      runtime?.onPtyExit(id, code, incarnationId, {
        providerExitObserved: true,
        ...(viewShown ? { viewShown } : {}),
        ...(cause ? { cause } : {})
      })
    },
    onData: (id, data, timestamp, sequenceChars, transformed) =>
      runtime?.onPtyData(id, data, timestamp, sequenceChars ?? data.length, transformed)
  })
}
