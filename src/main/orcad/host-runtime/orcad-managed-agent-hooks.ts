import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { adoptLoginShellAgentHomes } from '../../agent-hooks/installation/agent-home-login-shell'
import { hydrateAgentCliShellPath } from '../../agent-hooks/installation/local-agent-cli-presence'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { afterAgentHookDecision } from '../../agent-hooks/installation/agent-hook-host-settings'
import { watchClaudePermissionHookSettings } from '../../agent-hooks/installation/claude-permission-hook-reconcile'
import {
  reconcileStartupManagedAgentHooks,
  startDesktopAgentHooks
} from '../../agent-hooks/installation/managed-agent-hook-startup'
import { refreshInstalledOpenCodeStatusPlugins } from '../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import type { Store } from '../../persistence/loading-store/store'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { installLocalHookRootEvidence } from '../../agent-hooks/observations/local-hook-root-evidence'
import { botToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import { startMcpAgentFileSync } from '../../mcp-servers/agent-files/mcp-agent-file-sync'
import { bindCustomAcpAgentsStore } from '../../acp/launch/custom-acp-launch-registry'
import { bindCustomCliAgentsStore } from '../../agent-launch/custom-cli-agent-registry'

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
 * Reconcile hooks at startup as well as setting changes so newly managed hosts report status immediately.
 * Call `readinessPublished` once readiness is out; work held off the ready path starts then.
 */
export function startOrcadManagedAgentHooks(
  store: Store,
  onHookSettingsChanged: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  options: { desktopProfile?: boolean } = {}
): { readinessPublished: () => void } {
  const published = Promise.withResolvers<void>()
  let stopping = false
  const agentView = getClaudeAgentViewService()
  void agentView.reconcile(store.getSettings())
  registerCleanup(bindCustomAcpAgentsStore(store))
  registerCleanup(bindCustomCliAgentsStore(store))
  const removeSettingsListener = store.onSettingsChanged((updates, settings) => {
    void agentView.reconcile(settings)
    onHookSettingsChanged(updates, settings)
  })
  const getSettings = () => store.getSettings()
  const shouldHydrateShellPath = getAppEnvironment().isPackaged()
  const refreshOpenCode = (settings: GlobalSettings): void => {
    if (stopping) {
      return
    }
    try {
      refreshInstalledOpenCodeStatusPlugins(settings)
    } catch (error) {
      console.warn('[orcad] could not refresh OpenCode status plugins:', error)
    }
  }
  const stopManagedHooks = options.desktopProfile
    ? startDesktopAgentHooks({
        store,
        providerMaintenanceReady: published.promise,
        isPackaged: shouldHydrateShellPath,
        installManagedHooks: true,
        isQuitting: () => stopping,
        resolveCodexAccountHomes: () => [],
        resolveCodexLaunchHome: () => null
      })
    : watchClaudePermissionHookSettings(store, () => stopping)
  registerCleanup(() => {
    stopping = true
    removeSettingsListener()
    stopManagedHooks()
  })
  if (options.desktopProfile) {
    void afterAgentHookDecision(store, refreshOpenCode)
  } else {
    startCodexHooks({
      pathReady: shouldHydrateShellPath ? hydrateAgentCliShellPath() : Promise.resolve(),
      // Every orcad host defers this; it pays off on WSL, where finding codex stats Windows-drive PATH.
      startAfter: published.promise,
      isEnabled: () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex'),
      resolveLaunchHome: () => null
    })
    void adoptLoginShellAgentHomes().then(() =>
      reconcileStartupManagedAgentHooks({
        getSettings,
        isQuitting: () => stopping,
        shouldHydrateShellPath
      })
    )
    refreshOpenCode(getSettings())
  }
  // Grok's, Cursor's and Droid's own MCP files follow this host's list.
  void published.promise.then(() => registerCleanup(startMcpAgentFileSync()))
  return { readinessPublished: () => published.resolve() }
}
