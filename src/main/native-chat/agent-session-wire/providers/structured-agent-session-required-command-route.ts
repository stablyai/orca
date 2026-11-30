import type { StructuredAgentSessionCommandInput } from './structured-agent-session-command-run'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionAdapter
} from './structured-agent-session-adapter'

type RequiredCommand = 'compact' | 'recap'

function dispatchRequiredCommand(
  adapter: StructuredAgentSessionAdapter,
  command: RequiredCommand,
  input: StructuredAgentSessionCommandInput,
  unavailableMessage: string
): Promise<AgentSessionCommandAdmission> {
  const dispatch = adapter[command]
  if (!dispatch) {
    throw new Error(unavailableMessage)
  }
  return dispatch(input)
}

export const compactProviderSession = (
  adapter: StructuredAgentSessionAdapter,
  input: StructuredAgentSessionCommandInput
): Promise<AgentSessionCommandAdmission> =>
  dispatchRequiredCommand(adapter, 'compact', input, 'Compaction is unavailable for this provider.')

export const recapProviderSession = (
  adapter: StructuredAgentSessionAdapter,
  input: StructuredAgentSessionCommandInput
): Promise<AgentSessionCommandAdmission> =>
  dispatchRequiredCommand(adapter, 'recap', input, 'Recap is unavailable for this provider.')
