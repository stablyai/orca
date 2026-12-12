import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/providers/structured-agent-definition'
import { managedAgentCli } from '../managed-agent-cli/managed-agent-cli-registry'

export const PI_RPC_AGENT: DirectoryAccountAgentDefinition = {
  agent: 'pi',
  handleTransport: 'jsonl-rpc',
  accountHomeVariable: 'PI_CODING_AGENT_DIR',
  managedRuntime: () => managedAgentCli('pi').available(),
  // Every launch passes --append-system-prompt, and Pi builds its system prompt from it at each start.
  instructionsEachStart: true,
  capabilities: {
    rewind: true,
    portableRewind: true,
    fork: 'portable',
    compact: true,
    compactInstructions: true,
    threadGoal: false,
    contextUsage: true,
    imagePrompts: true,
    steering: 'inject',
    approvalEnforcement: 'provider'
  },
  restingOptions: {
    acceptsKey: (key) => key === 'model' || key === 'effort',
    fallbackModels: () => null,
    effortDefaultsToModel: false
  }
}
