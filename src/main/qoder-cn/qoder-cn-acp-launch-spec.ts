import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_CN_ACP_DIALECT } from '../acp/acp-dialects/qoder-cn-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { qoderUserConfigDir } from '../qoder/qoder-config-dir'
import { qoderCnDiscoveryArgs, qoderCnDiscoveryFolder } from './qoder-cn-discovery-config'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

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

export function qoderCnInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, '.qoder-cn', 'bin', 'qoderclicn'),
      win32.join(homePath, '.qoder-cn', 'bin'),
      win32.join(homePath, '.qoder-cn', 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, '.qoder-cn', 'bin'),
    posix.join(homePath, '.qoder-cn', 'entry')
  ]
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
    kind: 'session',
    inPrivateFolder: true,
    listsOnDemand: true,
    listingNamesConfiguredModel: false,
    createSessionFolder: qoderCnDiscoveryFolder,
    argsInSessionFolder: (folder, args, env, options) =>
      qoderCnDiscoveryArgs(folder, args, env, options)
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(qoderUserConfigDir(env, homePath, '.qoder-cn'), 'settings.json')
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_CN_SESSION_HISTORY
}
