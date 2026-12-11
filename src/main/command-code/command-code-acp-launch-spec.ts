import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverCommandCodeInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Command Code has no Session History scanner; `--resume` and `--session` still guard terminal resumes.
const COMMAND_CODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['command-code'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume', '--session']
    })
}

export const COMMAND_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'command-code',
  command: 'command-code',
  // A staged update would otherwise replace the binary when the chat starts.
  args: () => ['--no-auto-update', 'acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('command-code')?.loginCommand ?? [],
  // The CLI keeps its state under `$HOME/.commandcode` and reads no directory variable; the pin
  // records that one home so chats, sign-ins and listings agree on it.
  account: directoryAccountBinding('COMMAND_CODE_HOME', (homePath) =>
    join(homePath, '.commandcode')
  ),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // `cmd acp` is present by 1.93.0; 1.96.1 is the release verified against Orca.
  minimumVersions: ['1.93.0'],
  // Its ACP server reports session modes instead of a mode config option, so Orca applies these
  // through session/set_mode. A reopen reports the enforced mode, so a matching one is not rewritten.
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'auto-accept',
      auto: 'dont-ask',
      'full-access': 'bypass'
    },
    reopenReportsEnforcedMode: true
  },
  // Only a session lists models; `--no-session` keeps the throwaway listing out of user history.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    argsInSessionFolder: (_folder, args) => ['--no-session', ...args]
  },
  modelConfigFiles: ({ homePath }) => [
    join(homePath, '.commandcode', 'config.json'),
    join(homePath, '.commandcode', 'providers.json'),
    join(homePath, '.commandcode', 'auth.json')
  ],
  instructions: deliverCommandCodeInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  transcriptImport: null,
  sessionHistory: COMMAND_CODE_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's Command Code history.
  keepsEverySession: true
}
