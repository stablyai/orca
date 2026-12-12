import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_CN_ACP_DIALECT } from '../acp/acp-dialects/qoder-cn-dialect'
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
} from '../qoder/qoder-cli-listing'

// Qoder CLI CN keeps sessions under `$QODERCN_CONFIG_DIR` (default `~/.qoder-cn`); Session History
// does not scan `qoder-cn` rows yet, while `resumeAgents` still guards terminal resumes.
const QODER_CN_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['qoder-cn'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

/** Parses `qoderclicn --list-models` rows (`Display Name (model-id)` or bare `model-id`). */
export const parseQoderCnModelListing = parseQoderModelListing

export function qoderCnInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  return qoderCliInstallDirectories({
    homePath,
    configDirName: '.qoder-cn',
    commandName: 'qoderclicn',
    platform
  })
}

export const QODER_CN_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder-cn',
  command: 'qoderclicn',
  args: () => ['--acp'],
  env: {},
  dialect: QODER_CN_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qoder-cn')?.loginCommand ?? [],
  account: directoryAccountBinding('QODERCN_CONFIG_DIR', (homePath) => join(homePath, '.qoder-cn')),
  installDirectories: ({ homePath }) => qoderCnInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'command',
    args: ['--list-models'],
    parse: parseQoderCnModelListing,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(
      resolveQoderConfigDirectory(env, homePath, '.qoder-cn', 'QODERCN_CONFIG_DIR'),
      'settings.json'
    )
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_CN_SESSION_HISTORY
}
