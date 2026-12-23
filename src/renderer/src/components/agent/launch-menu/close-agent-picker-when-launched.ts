import { agentDefaultLaunchAsks } from '#shared/agent-session/options/selection/agent-default-model-consent'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { AgentLaunchAnswer } from '../AgentLaunchPromptComposer'

/** A picker closes after a launch unless the person is still answering its default-model question. */
export function closeAgentPickerWhenLaunched(
  close: () => void,
  result: AgentLaunchAnswer,
  draft?: { surface: string; choices: { model?: string } },
  catalog?: AgentSessionModelCatalogResult
): AgentLaunchAnswer {
  if (result instanceof Promise && draft && agentDefaultLaunchAsks(catalog, draft)) {
    return result.then((launched) => {
      if (launched !== false && launched !== 'declined') {
        close()
      }
      return launched
    })
  }
  if (result !== false) {
    close()
  }
  return result
}
