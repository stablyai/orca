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
import {
  ensureAgentHookBirthProof,
  runAfterAgentHookBirthProof
} from '../../agent-hooks/installation/agent-hook-birth-proof'
import { pendingAgentHookBirthProof } from '../../agent-hooks/installation/agent-hook-birth-proof-pending'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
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
  store: Pick<ProfilePreferences, 'getSettings' | 'onSettingsChanged'> &
    Parameters<typeof ensureAgentHookBirthProof>[0],
  setStatusHooksEnabled: (enabled: boolean) => void,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): { readinessPublished: () => void; onRemoteRuntimeClientReady?: () => void } {
  const published = Promise.withResolvers<void>()
  let stopping = false
  const agentView = getClaudeAgentViewService()
  // Null on every host but one a desktop just proved new to Orca; then hook setup waits for its record.
  const birthProof = ensureAgentHookBirthProof(store, getProfileUserDataPath())
  runAfterAgentHookBirthProof(birthProof, () => {
    void agentView.reconcile(store.getSettings())
  })
  const removeSettingsListener = store.onSettingsChanged((updates, settings) => {
    const pending = pendingAgentHookBirthProof()
    runAfterAgentHookBirthProof(pending, () => {
      void agentView.reconcile(pending ? store.getSettings() : settings)
    })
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
    startAfter: birthProof?.then(() => published.promise) ?? published.promise,
    isEnabled: () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex'),
    shouldWarmAnswer: () => isAgentStatusHooksSwitchedOnForAgent(getSettings(), 'codex'),
    resolveLaunchHome: () => null
  })
  void adoptLoginShellAgentHomes().then(() =>
    runAfterAgentHookBirthProof(birthProof, () =>
      reconcileStartupManagedAgentHooks({
        getSettings,
        isQuitting: () => stopping,
        shouldHydrateShellPath
      })
    )
  )
  // Grok's, Cursor's and Droid's own MCP files follow this host's list.
  void published.promise.then(() => registerCleanup(startMcpAgentFileSync()))
  runAfterAgentHookBirthProof(birthProof, () => {
    try {
      refreshInstalledOpenCodeStatusPlugins(getSettings())
    } catch (error) {
      console.warn('[orcad] could not refresh OpenCode status plugins:', error)
    }
  })
  return { readinessPublished: () => published.resolve() }
}
