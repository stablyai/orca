import { orcadGrantsUnaskedAgentHooks } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { adoptLoginShellAgentHomes } from '../../agent-hooks/installation/agent-home-login-shell'
import { hydrateAgentCliShellPath } from '../../agent-hooks/installation/local-agent-cli-presence'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent,
  isAgentStatusHooksSwitchedOnForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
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
 * Reconcile hooks at startup as well as setting changes so newly managed hosts report status immediately.
 * Call `readinessPublished` once readiness is out; work held off the ready path starts then.
 */
export function startOrcadManagedAgentHooks(
  store: Pick<ProfilePreferences, 'getSettings' | 'onSettingsChanged' | 'updateSettings'>,
  setStatusHooksEnabled: (enabled: boolean) => void,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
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
  registerCleanup(() => {
    stopping = true
    removeSettingsListener()
  })
  const getSettings = () => store.getSettings()
  const shouldHydrateShellPath = getAppEnvironment().isPackaged()
  startCodexHooks({
    pathReady: shouldHydrateShellPath ? hydrateAgentCliShellPath() : Promise.resolve(),
    // Every orcad host defers this; it pays off on WSL, where finding codex stats Windows-drive PATH.
    startAfter: published.promise,
    isEnabled: () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex'),
    shouldWarmAnswer: () => isAgentStatusHooksSwitchedOnForAgent(getSettings(), 'codex'),
    resolveLaunchHome: () => null
  })
  void adoptLoginShellAgentHomes().then(() =>
    reconcileStartupManagedAgentHooks({
      getSettings,
      writeConsent: (agentHookConsent) =>
        store.updateSettings({ agentHookConsent }, { notifyListeners: true }),
      isQuitting: () => stopping,
      shouldHydrateShellPath,
      // Consent is asked on the desktop for this computer; remote and WSL servers install as before.
      grantUnasked: orcadGrantsUnaskedAgentHooks(process.env)
    })
  )
  // Grok's, Cursor's and Droid's own MCP files follow this host's list; off with its switch.
  void published.promise.then(() => registerCleanup(startMcpAgentFileSync()))
  try {
    refreshInstalledOpenCodeStatusPlugins(getSettings())
  } catch (error) {
    console.warn('[orcad] could not refresh OpenCode status plugins:', error)
  }
  return { readinessPublished: () => published.resolve() }
}
