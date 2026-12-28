import type { DirectoryAccountAgentDefinition } from '../../../native-chat/agent-session-wire/providers/structured-agent-definition'

export const ZCODE_PROVIDER_TRANSPORT = 'zcode-app-server' as const

export const ZCODE_STRUCTURED_AGENT: DirectoryAccountAgentDefinition = {
  agent: 'zcode',
  handleTransport: ZCODE_PROVIDER_TRANSPORT,
  // ZCode isolates its SQLite session DB and config via ZCODE_STORAGE_DIR (not ZCODE_HOME).
  accountHomeVariable: 'ZCODE_STORAGE_DIR',
  instructionsEachStart: true,
  capabilities: {
    rewind: true,
    fork: 'checkpoint',
    compact: true,
    threadGoal: true,
    contextUsage: true,
    mcpServers: true,
    imagePrompts: true,
    steering: 'queue',
    approvalEnforcement: 'provider'
  },
  restingOptions: {
    acceptsKey: (key) => key === 'model' || key === 'effort' || key === 'interactionMode',
    fallbackModels: () => null,
    effortDefaultsToModel: false
  }
}
