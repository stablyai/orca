import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_CN_ACP_DIALECT } from '../acp/acp-dialects/qoder-cn-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { qoderUserConfigDir } from '../qoder/qoder-config-dir'
import {
  parseQoderModelListing,
  parseQoderResumeArgs,
  qoderEditionInstallDirectories,
  qoderSettingsFile
} from '../qoder/qoder-acp-launch-spec'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Qoder CLI CN keeps sessions under `$QODERCN_CONFIG_DIR` (default `~/.qoder-cn`); Session History
// does not scan `qoder-cn` rows yet, while `resumeAgents` still guards terminal resumes.
const QODER_CN_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['qoder-cn'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseQoderResumeArgs
}

/** Parses `qoderclicn --list-models` rows (`Display Name (model-id)` or bare `model-id`). */
export const parseQoderCnModelListing = parseQoderModelListing

export function qoderCnInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  return qoderEditionInstallDirectories(homePath, '.qoder-cn', 'qoderclicn', platform)
}

export const QODER_CN_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder-cn',
  command: 'qoderclicn',
  args: () => ['--acp'],
  env: {},
  dialect: QODER_CN_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qoder-cn')?.loginCommand ?? [],
  account: directoryAccountBinding('QODERCN_CONFIG_DIR', (homePath, env) =>
    qoderUserConfigDir(env, homePath, '.qoder-cn')
  ),
  installDirectories: ({ homePath }) => qoderCnInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'command',
    args: ['--list-models'],
    usesConfigFiles: true,
    parse: (stdout, input) =>
      parseQoderCnModelListing(
        stdout,
        input?.configFiles?.get(qoderSettingsFile(input, '.qoder-cn'))
      ),
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: (input) => [qoderSettingsFile(input, '.qoder-cn')],
  instructions: deliverAppendSystemPromptFileInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_CN_SESSION_HISTORY
}
