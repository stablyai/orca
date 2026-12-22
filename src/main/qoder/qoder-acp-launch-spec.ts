import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { qoderUserConfigDir } from './qoder-config-dir'
import { parseQoderModelListing } from './qoder-model-listing'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Qoder CLI keeps sessions under `$QODER_CONFIG_DIR` (default `~/.qoder`); Session History does not
// scan `qoder` rows yet, while `resumeAgents` still guards terminal resumes.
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
  account: directoryAccountBinding('QODER_CONFIG_DIR', (homePath) => join(homePath, '.qoder')),
  installDirectories: ({ homePath }) => qoderInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'command',
    args: ['--list-models'],
    parse: parseQoderModelListing,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(qoderUserConfigDir(env, homePath, '.qoder'), 'settings.json')
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_SESSION_HISTORY
}
