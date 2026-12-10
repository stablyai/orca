import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { deliverZenInstructions } from '../acp/launch/acp-instructions'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Chats and terminals share zen-agent's store under `~/.zenagent/projects/<project>/sessions`;
// `--resume <id>` reopens one from the terminal today (chat resume arrives with `session/load`).
const ZEN_SESSION_HISTORY: StructuredAgentSessionHistory = {
  // zen rows reach Session History once the vault scanner ships; this keeps resume argv exact.
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, { targetless: [], markers: ['-r', '--resume'] })
}

/** ZenAgent: the Python CLI `zen`; `zen acp` is its ACP v1 server, the TUI is the terminal agent. */
export const ZEN_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'zen',
  command: 'zen',
  // Orca answers permission requests itself, so the server never launches with zen's `--yes` auto mode.
  args: () => ['acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('zen')?.loginCommand ?? [],
  // zen-agent resolves its store from the home directory; the pin keeps it discoverable per account.
  account: directoryAccountBinding('ZENAGENT_HOME', (homePath) => join(homePath, '.zenagent')),
  installDirectories: ({ homePath }) => [
    join(homePath, '.local', 'bin'),
    join(homePath, '.venv', 'bin'),
    '/usr/local/bin'
  ],
  minimumVersions: ['0.18.0'],
  // The catalog arrives on the model config option a session opens with, so a throwaway session lists it.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true
  },
  instructions: deliverZenInstructions,
  transcriptImport: null,
  sessionHistory: ZEN_SESSION_HISTORY
}
