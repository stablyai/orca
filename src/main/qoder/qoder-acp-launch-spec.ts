import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { parseQoderModelListing } from './qoder-model-listing'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Qoder CLI keeps sessions under `$QODER_CONFIG_DIR` (default `~/.qoder`). History's `qoder` rows
// stay terminal-owned: no row agent maps them to a chat, while `resumeAgents` guards terminal resumes.
const QODER_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['qoder'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

function resolveQoderConfigDirForEnv(
  env: Readonly<Record<string, string>>,
  homePath: string
): string {
  const configured = env.QODER_CONFIG_DIR?.trim()
  return configured ? configured : join(homePath, '.qoder')
}

export function qoderInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, '.qoder', 'bin', 'qodercli'),
      win32.join(homePath, '.qoder', 'bin'),
      win32.join(homePath, '.qoder', 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, '.qoder', 'bin'),
    posix.join(homePath, '.qoder', 'bin', 'qodercli'),
    posix.join(homePath, '.qoder', 'entry')
  ]
}

export const QODER_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder',
  command: 'qodercli',
  args: () => ['--acp'],
  env: {},
  dialect: QODER_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qoder')?.loginCommand ?? [],
  // No authMethod: its advertised `qodercli-login` never answers `authenticate`, so a signed-out
  // session opens with -32000 and the person signs in from a terminal.
  account: directoryAccountBinding('QODER_CONFIG_DIR', (homePath) => join(homePath, '.qoder')),
  installDirectories: ({ homePath }) => qoderInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'command',
    args: ['--list-models'],
    parse: parseQoderModelListing,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(resolveQoderConfigDirForEnv(env, homePath), 'settings.json')
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  transcriptImport: null,
  sessionHistory: QODER_SESSION_HISTORY
}
