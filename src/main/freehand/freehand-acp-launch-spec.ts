import { isAbsolute, join, resolve } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { FREEHAND_ACP_DIALECT } from '../acp/acp-dialects/freehand-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import {
  folderContextFileHasOrcaText,
  removeFolderContextFile,
  writeFolderContextFile
} from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { markFreehandWorkspaceTrusted, resolveFreehandTrustRoot } from './workspace-trust'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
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

// $FREEHAND_HOME as the launched freehand resolves it: relative to its folder, else ~/.freehand.
function freehandHomeFromEnv(env: Readonly<Record<string, string>>, cwd: string): string | null {
  const override = env.FREEHAND_HOME?.trim()
  if (override) {
    return isAbsolute(override) ? override : resolve(cwd, override)
  }
  const home = env.HOME?.trim() || env.USERPROFILE?.trim()
  return home ? join(home, '.freehand') : null
}

// freehand sends the folder's AGENTS.md in a session's first message, and only reads it in a folder
// it trusts; a reopened session keeps the text it began with. A chat without instructions removes
// Orca's text. A chat has no trust prompt, so the folder is trusted before the text goes in.
const deliverFreehandInstructions: AcpInstructionsDelivery = {
  eachStart: false,
  withoutText: true,
  launch: async ({ text, cwd, env }) => {
    if (!text) {
      await removeFolderContextFile(cwd, 'AGENTS.md', 'Freehand')
      return (await folderContextFileHasOrcaText(cwd, 'AGENTS.md', 'Freehand')) ? null : {}
    }
    const home = freehandHomeFromEnv(env, cwd)
    const trusted =
      home !== null &&
      (await markFreehandWorkspaceTrusted(home, await resolveFreehandTrustRoot(cwd)))
    if (!trusted) {
      return null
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
