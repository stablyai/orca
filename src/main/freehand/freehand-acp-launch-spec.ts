import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { FREEHAND_ACP_DIALECT } from '../acp/acp-dialects/freehand-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import {
  folderContextFileHasOrcaText,
  removeFolderContextFile,
  writeFolderContextFile
} from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Chats and terminals share freehand's session store; `--resume <id>` reopens one and `-c` the latest.
const FREEHAND_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['freehand'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['--resume']
    })
}

// freehand sends the folder's AGENTS.md in a session's first message (in a folder the user trusts);
// a reopened session keeps the text it began with. A chat without instructions removes Orca's text.
const deliverFreehandInstructions: AcpInstructionsDelivery = {
  eachStart: false,
  withoutText: true,
  launch: async ({ text, cwd }) => {
    if (!text) {
      await removeFolderContextFile(cwd, 'AGENTS.md', 'Freehand')
      return (await folderContextFileHasOrcaText(cwd, 'AGENTS.md', 'Freehand')) ? null : {}
    }
    return (await writeFolderContextFile(cwd, 'AGENTS.md', 'Freehand', text)) ? {} : null
  }
}

export const FREEHAND_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'freehand',
  command: 'freehand',
  args: () => ['acp'],
  env: {},
  dialect: FREEHAND_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('freehand')?.loginCommand ?? [],
  // $FREEHAND_HOME holds config.json, auth.json and sessions.
  account: directoryAccountBinding('FREEHAND_HOME', (homePath) => join(homePath, '.freehand')),
  // The install script's default location.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // The oldest release checked to serve ACP sessions.
  minimumVersions: ['0.1.6'],
  // freehand keeps its model and connection in ~/.freehand/config.json; ACP exposes no model option.
  modelDiscovery: {
    kind: 'unavailable',
    reason: 'freehand picks its model in its own settings and lists none over ACP'
  },
  instructions: deliverFreehandInstructions,
  instructionsInWorkspace: true,
  // freehand has no session/close or delete and keeps every session in ~/.freehand/sessions.
  keepsEverySession: true,
  transcriptImport: null,
  sessionHistory: FREEHAND_SESSION_HISTORY
}
