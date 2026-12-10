import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { ACP_CHAT_COMMAND_IGNORING_TERMINAL } from '../../shared/agent-launch/catalog/acp-chat-command-display'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const { command, args } = ACP_CHAT_COMMAND_IGNORING_TERMINAL.trae
const traeHome = (homePath: string, env: NodeJS.ProcessEnv) =>
  join(env.HOME || env.USERPROFILE || homePath, '.trae')
const directoryBinding = directoryAccountBinding('TRAECLI_HOME', traeHome)

const TRAE_ACCOUNT: AcpAccountBinding = {
  ...directoryBinding,
  environment: (home, env) => {
    const pinned = directoryBinding.environment(home, env)
    // An explicit TRAECLI_HOME changes where Trae reads its saved sign-in.
    return env.TRAECLI_HOME === undefined && pinned.TRAECLI_HOME === traeHome(homedir(), env)
      ? env
      : pinned
  }
}

const TraeModels = lazyZodSchema(() =>
  z.array(z.object({ name: z.string().min(1), description: z.string().optional() }))
)

export const TRAE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'trae',
  command,
  ignoreAgentCommandSetting: true,
  args: () => [...args],
  env: {},
  dialect: {
    authenticationRequired: (error) => /authentication required/i.test(error.message)
  },
  loginCommand: ['traecli', 'login'],
  account: TRAE_ACCOUNT,
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  minimumVersions: ['0.221.0'],
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypass_permissions' },
    checkAutoOffered: true,
    reopenReportsEnforcedMode: true
  },
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    // ACP identifies models by the listing's name, not its config_name.
    parse: (stdout) =>
      TraeModels.parse(JSON.parse(stdout)).map(({ name, description }) => ({
        id: name,
        label: name,
        description,
        isDefault: false,
        efforts: [],
        effortsKnown: false
      })),
    listingNamesConfiguredModel: false
  },
  instructions: {
    eachStart: true,
    launch: async ({ text }) => ({
      systemPrompt: { mode: 'append', content: [{ type: 'text', text }] }
    })
  },
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  keepsEverySession: true
}
