import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

type QoderVariant = 'qoder' | 'qoder-cn'

type QoderLaunchSpecOptions = {
  agent: QoderVariant
  command: string
  configDirName: string
  configDirEnv: 'QODER_CONFIG_DIR' | 'QODERCN_CONFIG_DIR'
  userLaunchArgs?: NonNullable<AcpLaunchSpec['userLaunchArgs']>
}

function qoderSessionHistory(agent: QoderVariant): StructuredAgentSessionHistory {
  return {
    rowAgents: agent === 'qoder' ? ['qoder'] : [],
    ...(agent === 'qoder-cn' ? { resumeAgents: ['qoder-cn'] as const } : {}),
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['-r', '--resume']
      })
  }
}

function qoderInstallDirectoriesFor(
  homePath: string,
  configDirName: string,
  command: string
): string[] {
  if (process.platform === 'win32') {
    return [
      win32.join(homePath, configDirName, 'bin', command),
      win32.join(homePath, configDirName, 'bin'),
      win32.join(homePath, configDirName, 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, configDirName, 'bin'),
    posix.join(homePath, configDirName, 'entry')
  ]
}

export function createQoderLaunchSpec({
  agent,
  command,
  configDirName,
  configDirEnv,
  userLaunchArgs
}: QoderLaunchSpecOptions): AcpLaunchSpec {
  return {
    agent,
    command,
    args: () => ['--acp'],
    env: {},
    dialect: QODER_ACP_DIALECT,
    loginCommand: agentSessionSetupFor(agent)?.loginCommand ?? [],
    account: directoryAccountBinding(configDirEnv, (homePath) => join(homePath, configDirName)),
    installDirectories: ({ homePath }) =>
      qoderInstallDirectoriesFor(homePath, configDirName, command),
    modelDiscovery: {
      kind: 'session',
      listingNamesConfiguredModel: false,
      inPrivateFolder: true
    },
    modelConfigFiles: ({ env, homePath }) => {
      const configured = env[configDirEnv]?.trim()
      return [join(configured || join(homePath, configDirName), 'settings.json')]
    },
    instructions: deliverAppendSystemPromptFileInstructions,
    ...(userLaunchArgs ? { userLaunchArgs } : {}),
    // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
    absoluteMcpCommands: true,
    transcriptImport: null,
    sessionHistory: qoderSessionHistory(agent)
  }
}
