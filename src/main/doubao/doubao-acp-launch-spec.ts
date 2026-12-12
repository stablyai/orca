import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { DOUBAO_ACP_DIALECT } from '../acp/acp-dialects/doubao-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Doubao keeps chats in the user's home and has no account-home override variable, so this is
// only Orca's stable identity for the launch.
const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: {},
  dialect: DOUBAO_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: directoryAccountBinding('DOUBAO_HOME', (homePath) => join(homePath, '.doubao')),
  // Installed globally from npm and resolved from PATH on every platform.
  installDirectories: () => [],
  // Doubao lists models in a session's config options, not through a standalone catalog.
  modelDiscovery: {
    kind: 'unavailable',
    reason: 'Doubao lists its models in the session config, not through a standalone catalog'
  },
  // Doubao enforces its own `_permissions` selector; Orca does not answer its requests.
  permissionModeConfig: {
    values: {
      ask: 'ask_always',
      'accept-edits': 'ask_risky',
      auto: 'ask_risky',
      'full-access': 'always_allow'
    }
  },
  transcriptImport: null,
  sessionHistory: DOUBAO_SESSION_HISTORY
}
