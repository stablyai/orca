import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { OI_ACP_DIALECT } from '../acp/acp-dialects/oi-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import {
  folderContextFileHasOrcaText,
  removeFolderContextFile,
  writeFolderContextFile
} from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type {
  StructuredAgentResumeInvocation,
  StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// oi's options that take the next word as their value, whatever it looks like.
const OI_VALUE_OPTIONS = new Set([
  '-p',
  '--print',
  '--prompt-file',
  '--output-format',
  '--image',
  '--file',
  '-s',
  '--session',
  '-m',
  '--model',
  '--effort',
  '--sandbox',
  '--db',
  '--write-root',
  '--plugin'
])

// oi keeps one session variable, so the last `-s`/`--session` wins; `--` is an ordinary argument.
function parseOiResumeArgs(args: readonly string[]): StructuredAgentResumeInvocation | null {
  let target: string | null = null
  let cont = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!
    if (token === '-c' || token === '--continue') {
      cont = true
    } else if (token === '-s' || token === '--session') {
      const value = args[index + 1]
      if (value !== undefined) {
        target = value
        index += 1
      }
    } else if (OI_VALUE_OPTIONS.has(token)) {
      index += 1
    }
  }
  if (target !== null) {
    return { target }
  }
  return cont ? { target: null } : null
}

// Chats and terminals share oi's event store; `-s <id>` reopens one and `-c` the latest in the folder.
const OI_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['oi'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseOiResumeArgs,
  parseResumeAfterTerminator: true
}

// oi adds the folder's AGENTS.md to its system prompt when the session starts; a chat without
// instructions removes Orca's text again so the next chat does not inherit it.
const deliverOiInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  withoutText: true,
  launch: async ({ text, cwd }) => {
    if (!text) {
      await removeFolderContextFile(cwd, 'AGENTS.md', 'oi')
      return (await folderContextFileHasOrcaText(cwd, 'AGENTS.md', 'oi')) ? null : {}
    }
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
