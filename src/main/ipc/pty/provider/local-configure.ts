import { ptyHookSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { readPersistedWindowsPathSegmentsAsync } from '../../../pty/environment/windows-environment-path'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { inheritOmpLaunchEnvironment } from '../../../pty/host-env/omp-launch-environment'
import { withPolytokenWslRelayLaunch } from '../../../pty/host-env/polytoken-relay-launch'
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
import { detectBareShellPluginAgentsOnPath } from '../../../agent-hooks/installation/bare-shell-plugin-agent-presence'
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
  const buildLocalSpawnEnv = async (
    id: Parameters<NonNullable<LocalPtyProviderOptions['buildSpawnEnv']>>[0],
    baseEnv: Parameters<NonNullable<LocalPtyProviderOptions['buildSpawnEnv']>>[1],
    ctx: Parameters<NonNullable<LocalPtyProviderOptions['buildSpawnEnv']>>[2],
    launchSignal?: AbortSignal
  ): Promise<Record<string, string>> => {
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
    const isWsl = ctx?.isWsl === true
    const hooks = ptyHookSettings(getSettings, isWsl)
    const ptySettings = hooks.settings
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
      launchEnv: ctx?.explicitEnv,
      launchSignal,
      launchAgent: ctx?.launchAgent,
      launchCommand: ctx?.command
    })
    await getClaudeAgentViewService().readyForLaunch({
      awaitingHookDecision: hooks.awaitingHookDecision,
      settings: ptySettings,
      isWsl: ctx?.isWsl,
      launchAgent: ctx?.launchAgent,
      launchCommand: ctx?.command
    })
    const { enabled: agentStatusHooksEnabled, claudeEnabled } = hooks
    const [agentsOnPath, wslHookRelay, claudeSideloadRefused, hasPairedRemoteClients] =
      await Promise.all([
        agentStatusHooksEnabled
          ? detectBareShellPluginAgentsOnPath(
              ptySettings,
              ctx?.launchAgent || ctx?.command?.trim() ? undefined : hooks.pluginFiles
            )
          : Promise.resolve(undefined),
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
        runtime?.parts.host.hasPairedRemoteClients() ?? Promise.resolve(false)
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
      ...hooks.options(),
      agentsOnPath,
      claudeSubagentNavigationEnabled: ptySettings?.claudeSubagentNavigationEnabled,
      claudeSideloadRefused,
      networkProxySettings: ptySettings,
      explicitEnv: ctx?.explicitEnv,
      routeBrowserOpensToClient: runtime?.parts.host.shouldRelayTerminalBrowserOpens(),
      hasPairedRemoteClients,
      hostAllowsOsc52Clipboard: ptySettings?.terminalAllowOsc52Clipboard !== false
    })
    // Supply terminal identity at process start so agents can address orchestration without another RPC.
    const requestedHandle = baseEnv.ORCA_TERMINAL_HANDLE
    const preAllocatedHandle =
      requestedHandle && trustedTerminalHandleEnv.has(requestedHandle)
        ? requestedHandle
        : runtime?.parts.records.preAllocateHandleForPty(id)
    if (requestedHandle && requestedHandle !== preAllocatedHandle) {
      delete env.ORCA_TERMINAL_HANDLE
    }
    if (preAllocatedHandle) {
      env.ORCA_TERMINAL_HANDLE = preAllocatedHandle
    }
    stampWslOrchestrationCompatibilityHost(
      env,
      runtime?.parts.orchestration.getOrchestrationCompatibilityHostId(),
      ctx?.isWsl === true ? ctx.wslDistro : null
    )
    stampRuntimeSourceEnv(
      env,
      getRuntimeSourceStamp(runtime?.parts.host, getAppEnvironment().getPath('userData'))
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
        () =>
          withPolytokenWslRelayLaunch(
            {
              enabled: ctx?.isWsl === true,
              ptyId: id,
              launchAgent: ctx?.launchAgent,
              env: ctx?.explicitEnv
            },
            (launchSignal) => buildLocalSpawnEnv(id, baseEnv, ctx, launchSignal)
          )
      ),
    onSpawned: (id, incarnationId) => {
      const worktreeId = ptyWorktreeId.get(id)
      if (worktreeId) {
        runtime?.parts.window.windowOwnership?.bindPty(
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
