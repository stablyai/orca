import { join } from 'node:path'
import { z } from 'zod'
import { SessionModelStateSchema, type ModelInfo } from '../acp/generated/acp-protocol.generated'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

function modelEfforts(model: ModelInfo) {
  const values = z.array(z.string().min(1)).safeParse(model._meta?.reasoningEfforts).data ?? []
  return { efforts: values.map((value) => ({ value, label: value })), defaultEffort: values[0] }
}

export const SAKANA_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'sakana',
  command: 'sakana',
  args: ({ fullAccess, model }) => [
    'acp',
    ...(fullAccess ? ['--yolo'] : []),
    ...(model ? ['--model', model] : [])
  ],
  launchesWithModel: true,
  env: {},
  dialect: { toolName: (update) => update.title ?? undefined, modelEfforts },
  account: directoryAccountBinding('SAKANA_HOME', (home) => join(home, '.sakana')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  versionArgs: ['acp'],
  minimumVersions: ['0.2.1'],
  loginCommand: agentSessionSetupFor('sakana')?.loginCommand ?? [],
  absoluteMcpCommands: true,
  permissionModeConfig: { values: { ask: 'ask', 'full-access': 'auto' }, fullAccessAtLaunch: true },
  modelDiscovery: {
    kind: 'initialize',
    listingNamesConfiguredModel: true,
    async read(_initialized, connection) {
      const reply = await connection.requestSessionFreeExtension('_sakana/models', {})
      const { currentModelId, availableModels } = SessionModelStateSchema.parse(reply)
      return availableModels.map((model) => ({
        id: model.modelId,
        label: model.name,
        isDefault: model.modelId === currentModelId,
        ...modelEfforts(model)
      }))
    }
  },
  modelConfigFiles: ({ env, homePath }) => {
    const home = env.SAKANA_HOME || join(homePath, '.sakana')
    return ['models.json', 'state.json', 'config.toml'].map((name) => join(home, name))
  },
  instructions: {
    eachStart: false,
    launch: async ({ text }) => ({ sessionMeta: { sakana: { systemPrompt: text } } })
  },
  compaction: true,
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['sakana'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      args.includes('--fork')
        ? null
        : resumeInvocationFromOptions(args, { targetless: ['--last'], markers: ['resume'] })
  },
  keepsEverySession: true
}
