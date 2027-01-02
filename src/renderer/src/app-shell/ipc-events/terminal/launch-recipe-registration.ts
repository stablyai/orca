import { useAppStore } from '@/store/index'
import type { PaneLaunchRecipe } from '#shared/terminal/pty/lifecycle/terminal-attachment-launch-result'
import { customAgentIdOfLaunch } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { getCustomCliAgentConfig } from '#shared/agent-status/process/custom-cli-process-registry'
import { customCliAgentIdentity } from '@/lib/agent-catalog/agent-catalog'
import { tryMakePaneKey } from '@/hooks/ipc-events/agent-status/agent-status-routing'

/** Record a pane's launch recipe so a later resume replays its flags. */
export function registerLaunchRecipe(recipe: PaneLaunchRecipe): void {
  const paneKey = tryMakePaneKey(recipe.tabId, recipe.leafId)
  if (paneKey) {
    const customId = customAgentIdOfLaunch(recipe.launchConfig)
    const customConfig = customId ? getCustomCliAgentConfig(customId) : null
    useAppStore.getState().registerAgentLaunchConfig(paneKey, recipe.launchConfig, {
      // Main names a custom agent only by its id; the pane's tab and header show its name and icon.
      ...(customConfig ? { customCliAgent: customCliAgentIdentity(customConfig) } : {}),
      ...(recipe.launchAgent ? { agentType: recipe.launchAgent } : {}),
      ...(recipe.launchToken ? { launchToken: recipe.launchToken } : {}),
      tabId: recipe.tabId,
      leafId: recipe.leafId
    })
  }
}
