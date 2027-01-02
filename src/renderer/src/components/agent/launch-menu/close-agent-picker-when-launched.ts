import { agentDefaultLaunchModel } from '#shared/agent-session/options/selection/agent-default-model-consent'
import {
  agentPickerFreshLaunchInputs,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { AgentLaunchAnswer } from '../launch-prompt/AgentLaunchPromptComposer'

/** A picker closes after a launch unless the person is still answering its default-model question. */
export function closeAgentPickerWhenLaunched(
  close: () => void,
  result: AgentLaunchAnswer,
  draft?: AgentPickerDraft,
  entry?: AgentPickerEntry
): AgentLaunchAnswer {
  if (result instanceof Promise && draft?.surface === 'chat' && entry) {
    const inputs = agentPickerFreshLaunchInputs(
      draft,
      { surface: 'chat', executionHostId: undefined },
      entry
    )
    if (
      agentDefaultLaunchModel(
        entry.catalog,
        inputs.chatSessionOptions ?? inputs.sessionOptions,
        draft?.agent ?? entry.agent
      )
    ) {
      return result.then((launched) => {
        if (launched !== false && launched !== 'declined') {
          close()
        }
        return launched
      })
    }
  }
  if (result !== false) {
    close()
  }
  return result
}
