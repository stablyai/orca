import { join } from 'node:path'
import { z } from 'zod'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'

const traeModelsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      config_name: z.string().min(1),
      name: z.string().min(1),
      description: z.string().optional()
    })
  )
)

export const TRAE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'trae',
  command: 'trae-agent',
  ignoreAgentCommandSetting: true,
  args: () => ['acp', 'serve'],
  env: {},
  dialect: { processScopedMessageIds: true },
  minimumVersions: ['0.218.0'],
  loginCommand: agentSessionSetupFor('trae')?.loginCommand ?? [],
  account: directoryAccountBinding('TRAE_HOME', (homePath) => join(homePath, '.trae')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypass_permissions' },
    reopenReportsEnforcedMode: true
  },
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    listingNamesConfiguredModel: false,
    parse: (stdout) =>
      traeModelsSchema.parse(JSON.parse(stdout)).map((model) => ({
        id: model.config_name,
        label: model.name,
        description: model.description,
        isDefault: false,
        efforts: []
      }))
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
