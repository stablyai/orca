import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { OI_ACP_DIALECT } from '../acp/acp-dialects/oi-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { writeFolderContextFile } from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Chats and terminals share oi's event store; `-s <id>` reopens one and `-c` the latest in the folder.
// oi reads `--` as an ordinary argument, so a resume flag after it still opens that session.
const OI_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['oi'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-s', '--session']
    }),
  parseResumeAfterTerminator: true
}

// oi adds the folder's AGENTS.md to its system prompt when the session starts.
const deliverOiInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text, cwd }) => {
    return (await writeFolderContextFile(cwd, 'AGENTS.md', 'oi', text)) ? {} : null
  }
}

export const OI_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'oi',
  command: 'oi',
  args: () => ['rpc'],
  env: {},
  dialect: OI_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('oi')?.loginCommand ?? [],
  // XDG_CONFIG_HOME/oi holds config.json, projects.json and skills; the event store stays in XDG_DATA_HOME.
  account: directoryAccountBinding('XDG_CONFIG_HOME', (homePath) => join(homePath, '.config')),
  // The install script's default location.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // The oldest release checked to serve ACP chats.
  minimumVersions: ['0.1.22'],
  // The session's `mode` option: Ask / Auto / Yolo. `read-only` is not one of Orca's modes.
  permissionModeConfig: { values: { ask: 'ask', auto: 'auto', 'full-access': 'yolo' } },
  // session/new lists the configured models as the `model` option's choices; `--no-save` keeps the
  // listing session out of the user's event store.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    argsInSessionFolder: (_folder, args) => [...args, '--no-save']
  },
  instructions: deliverOiInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  // oi has no session delete, so sessions live in the user's event store; Orca runs no naming tasks there.
  keepsEverySession: true,
  transcriptImport: null,
  sessionHistory: OI_SESSION_HISTORY
}
