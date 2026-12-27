import { join } from 'node:path'
import { ACP_CHAT_COMMAND_IGNORING_TERMINAL } from '#shared/agent-launch/catalog/acp-chat-command-display'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { MISTRAL_VIBE_ACP_DIALECT } from '../acp/acp-dialects/mistral-vibe-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { AcpLaunchGate } from '../acp/launch/acp-launch-gate'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { deliverMistralVibeInstructions } from './mistral-vibe-instructions'

// Chats and terminals share VIBE_HOME's sessions; Session History does not list Vibe rows yet.
const MISTRAL_VIBE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['mistral-vibe'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['--resume']
    })
}

export const MISTRAL_VIBE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'mistral-vibe',
  command: ACP_CHAT_COMMAND_IGNORING_TERMINAL['mistral-vibe'].command,
  // The terminal agent's Command setting runs `vibe`, which serves no ACP.
  ignoreAgentCommandSetting: true,
  args: () => [...ACP_CHAT_COMMAND_IGNORING_TERMINAL['mistral-vibe'].args],
  // Set in the user's Vibe config, this would run every tool without asking, even in Ask.
  env: { VIBE_BYPASS_TOOL_PERMISSIONS: 'false' },
  dialect: MISTRAL_VIBE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('mistral-vibe')?.loginCommand ?? [],
  account: directoryAccountBinding('VIBE_HOME', (homePath) => join(homePath, '.vibe')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // The first release to say that another process holds a session; 3.2.1 cannot, and 3.2.0 cannot
  // delete the session that lists models.
  minimumVersions: ['3.2.2'],
  // smart-approve depends on the account.
  permissionModeConfig: {
    values: {
      ask: 'ask',
      'accept-edits': 'accept-edits',
      auto: 'smart-approve',
      'full-access': 'auto-approve'
    },
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    listsOnDemand: true
  },
  modelConfigFiles: ({ env, homePath }) => {
    const vibeHome = readEnvironmentVariable(env, 'VIBE_HOME') || join(homePath, '.vibe')
    return ['config.toml', '.env', 'auth_mechanism.json'].map((name) => join(vibeHome, name))
  },
  // On Windows, two first starts at once fail while both unpack Vibe's built-in plugins.
  launchGate: new AcpLaunchGate('Mistral Vibe'),
  instructions: deliverMistralVibeInstructions,
  takesUnadvertisedDirectories: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: null,
  sessionHistory: MISTRAL_VIBE_SESSION_HISTORY
}
