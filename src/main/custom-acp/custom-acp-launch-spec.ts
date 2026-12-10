import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const CUSTOM_ACP_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

// Plain ACP only: no agent-specific tool titles, modes or errors.
const CUSTOM_ACP_DIALECT: AcpDialect = {}

/** The user's own ACP agent: its command, arguments and environment are its Agent settings. */
export const CUSTOM_ACP_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'custom-acp',
  // Not a real program: with no Command set, the chat reports the agent as not installed.
  command: 'custom-acp',
  args: () => [],
  userLaunchArgs: (tokens) => [...tokens],
  env: {},
  dialect: CUSTOM_ACP_DIALECT,
  loginCommand: [],
  // A server that asks to authenticate gets its first advertised method; the user started it.
  authMethod: ({ advertised }) => advertised[0],
  // Chats pin a home like every ACP agent; the agent may ignore it.
  account: directoryAccountBinding('ORCA_ACP_AGENT_HOME', (homePath) => homePath),
  installDirectories: () => [],
  // Lists from a throwaway session in the chat's folder, only when the agent can delete it after.
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
  transcriptImport: null,
  sessionHistory: CUSTOM_ACP_SESSION_HISTORY
}
