import { join } from 'node:path'
import { ACP_CHAT_COMMAND_IGNORING_TERMINAL } from '../../shared/agent-launch/catalog/acp-chat-command-display'
import { NCA_MACOS_ACP, NCA_MACOS_SERVER } from '../../shared/agent-launch/catalog/nca'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { NCA_ACP_DIALECT } from '../acp/acp-dialects/nca-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { SetSessionConfigOptionResponseSchema } from '../acp/generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { buildAcpOptionsMenu } from '../acp/options/acp-model-menu'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const chat = ACP_CHAT_COMMAND_IGNORING_TERMINAL.nca
const bundled = process.platform === 'darwin'

const defaultHome = (homePath: string, env: NodeJS.ProcessEnv) =>
  join(resolveAbsoluteDirOverride(env.HOME, homePath), '.nca')

export const NCA_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'nca',
  command: bundled ? NCA_MACOS_ACP : chat.command,
  ignoreAgentCommandSetting: true,
  args: ({ fullAccess }) => [
    ...chat.args,
    ...(bundled ? ['--server-bin', NCA_MACOS_SERVER] : []),
    ...(fullAccess
      ? ['--permission-ceiling', 'full_access', '--permission-mode', 'full_access']
      : [])
  ],
  env: {},
  dialect: NCA_ACP_DIALECT,
  // NCA accepts ACP embedded text, but does not consume session/new instructions in _meta.
  instructions: {
    eachStart: true,
    promptOnly: true,
    launch: async ({ text }) => ({ openingContext: () => text })
  },
  loginCommand: [],
  account: directoryAccountBinding('NCA_DATA_HOME', defaultHome),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  permissionModeConfig: {
    values: { ask: 'default', 'full-access': 'full_access' },
    readOnly: { args: ['--permission-mode', 'read_only'], mode: 'read_only' },
    interactiveAskArgs: ['--permission-ceiling', 'full_access', '--permission-mode', 'default'],
    reopenReportsEnforcedMode: true
  },
  modelDiscovery: {
    kind: 'initialize',
    listingNamesConfiguredModel: true,
    read: async (initialized, connection) => {
      if (!initialized.agentCapabilities?.sessionCapabilities?.options) {
        throw new Error('NCA model discovery requires session/options')
      }
      const { configOptions } = SetSessionConfigOptionResponseSchema.parse(
        await connection.requestSessionFreeExtension('session/options', undefined)
      )
      const { models, current } = buildAcpOptionsMenu(
        NCA_ACP_DIALECT,
        configOptions,
        null,
        undefined
      )
      return models.map((model) =>
        model.id === current.model
          ? {
              ...model,
              isDefault: true,
              ...(current.effort ? { defaultEffort: current.effort } : {})
            }
          : model
      )
    }
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(resolveAbsoluteDirOverride(env.NCA_DATA_HOME, defaultHome(homePath, env)), 'config.toml')
  ],
  // NCA rejects non-empty mcpServers. It loads its own MCP configuration on the host.
  botToolsOff: 'NCA only loads tools configured in NCA',
  resumePreference: 'resume',
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['nca'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, { targetless: [], markers: ['--resume'] })
  },
  keepsEverySession: true
}
