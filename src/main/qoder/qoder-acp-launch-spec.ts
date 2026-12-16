import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import {
  parseQoderModelListing,
  qoderCliInstallDirectories,
  resolveQoderConfigDirectory
} from './qoder-cli-listing'

// Qoder CLI keeps sessions under `$QODER_CONFIG_DIR` (default `~/.qoder`); its rows carry the
// `qoder` agent, while `resumeAgents` also guards terminal resumes.
const QODER_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['qoder'],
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
  return qoderCliInstallDirectories({
    homePath,
    configDirName: '.qoder',
    commandName: 'qodercli',
    platform
  })
}

export const QODER_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder',
  // `qoder` is the legacy dispatcher; the standalone binary that serves ACP is `qodercli`.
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
    join(resolveQoderConfigDirectory(env, homePath, '.qoder', 'QODER_CONFIG_DIR'), 'settings.json')
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_SESSION_HISTORY
}
