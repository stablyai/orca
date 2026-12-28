import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listGuestCodexAccountHomesAsync } from '../../codex-accounts/managed-homes/guest-codex-account-homes'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import { isWslHostOrcadProcessAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { adoptLoginShellAgentHomes } from '../../agent-hooks/installation/agent-home-login-shell'
import { scheduleOpenCodeHookRefresh } from '../../agent-hooks/installation/agent-hook-launch-state'
import { hydrateAgentCliShellPath } from '../../agent-hooks/installation/local-agent-cli-presence'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { watchClaudePermissionHookSettings } from '../../agent-hooks/installation/claude-permission-hook-reconcile'
import { reconcileStartupManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-startup'
import { refreshInstalledOpenCodeStatusPlugins } from '../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import type { ProfilePreferences } from '../../persistence/loading-store/profile-preferences/profile-preferences'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { installLocalHookRootEvidence } from '../../agent-hooks/observations/local-hook-root-evidence'
import { botToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import { startMcpAgentFileSync } from '../../mcp-servers/agent-files/mcp-agent-file-sync'

/** SSH and WSL-host panes run beside this host, so it proves which agent owns each pane, from the
 *  first record its startup replay reads. */
export function startOrcadAgentHookServer(
  server: AgentHookServer,
  options: Parameters<AgentHookServer['start']>[0]
): Promise<void> {
  installLocalHookRootEvidence(server)
  return server.start(options)
}

/** The agents' loopback listeners: the hook server and the bots' tool relay. */
export function stopOrcadAgentListeners(server: AgentHookServer): void {
  server.stop()
  botToolRelay.close()
}

/**
 * Refresh existing scripts here. Each agent installs its hooks at terminal launch.
 * Call `readinessPublished` once readiness is out; work held off the ready path starts then.
 */
export function startOrcadManagedAgentHooks(
  store: Pick<ProfilePreferences, 'getSettings' | 'onSettingsChanged'>,
  setStatusHooksEnabled: (enabled: boolean) => void,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  getCodexRuntimeHome: () => CodexRuntimeHomeService | undefined
): { readinessPublished: () => void } {
  const published = Promise.withResolvers<void>()
  let stopping = false
  const agentView = getClaudeAgentViewService()
  void agentView.reconcile(store.getSettings())
  const removeSettingsListener = store.onSettingsChanged((updates, settings) => {
    void agentView.reconcile(settings)
    if ('agentStatusHooksEnabled' in updates) {
      setStatusHooksEnabled(isAgentStatusHooksEnabled(settings))
    }
  })
  const stopPermissionHookWatch = watchClaudePermissionHookSettings(store, () => stopping)
  registerCleanup(() => {
    stopping = true
    removeSettingsListener()
    stopPermissionHookWatch()
  })
  const getSettings = () => store.getSettings()
  const shouldHydrateShellPath = getAppEnvironment().isPackaged()
  startCodexHooks({
    pathReady: shouldHydrateShellPath ? hydrateAgentCliShellPath() : Promise.resolve(),
    // Every orcad host defers this; it pays off on WSL, where finding codex stats Windows-drive PATH.
    startAfter: published.promise,
    isEnabled: () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex'),
    // A WSL bridge still owns the shared registrations. SSH accounts own independent hook files.
    resolveAccountHomes: async () =>
      (await isWslHostOrcadProcessAsync())
        ? undefined
        : {
            inPlace: await listGuestCodexAccountHomesAsync(),
            mirrored: getCodexRuntimeHome()?.getManagedHostAccountHomesForSessionDiscovery()
          },
    resolveLaunchHome: () =>
      getCodexRuntimeHome()?.resolveHostCodexHomePathForLaunchReadOnly() ?? null
  })
  void reconcileStartupManagedAgentHooks({
    getSettings,
    isQuitting: () => stopping,
    loginHomesReady: adoptLoginShellAgentHomes()
  })
  // Grok's, Cursor's and Droid's own MCP files follow this host's list.
  void published.promise.then(() => registerCleanup(startMcpAgentFileSync()))
  scheduleOpenCodeHookRefresh(() =>
    refreshInstalledOpenCodeStatusPlugins(getSettings(), () => stopping)
  )
  return { readinessPublished: () => published.resolve() }
}
