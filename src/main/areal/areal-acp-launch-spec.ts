import { join, resolve } from 'node:path'
import { z } from 'zod'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { deleteEnvKeys } from '../../shared/runtime/install-sibling-require'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { AREAL_ACP_DIALECT } from '../acp/acp-dialects/areal-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const modelListing = lazyZodSchema(() =>
  z.object({
    defaultModel: z.string().nullable(),
    models: z.array(
      z.object({
        id: z.string().min(1),
        providerId: z.string().min(1),
        name: z.string().min(1),
        available: z.boolean(),
        reasoningEfforts: z.array(z.string().min(1))
      })
    )
  })
)

function effortLabel(value: string): string {
  // Orca already offers “Default” to inherit the agent's configured effort.
  if (value === 'default') {
    return 'Model default'
  }
  return value === 'xhigh' ? 'Extra High' : value[0].toUpperCase() + value.slice(1)
}

function parseModels(stdout: string) {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch {
    return []
  }
  const listing = modelListing.safeParse(json)
  if (!listing.success) {
    return []
  }
  const { models, defaultModel } = listing.data
  const available = models.filter((model) => model.available)
  const selected = available.find((model) => model.id === defaultModel) ?? available[0]
  return available.map(({ id, name, providerId, reasoningEfforts }) => ({
    id,
    label: id === `${providerId}:${name}` ? `${name} (${providerId})` : name,
    isDefault: id === selected?.id,
    efforts: reasoningEfforts.map((value) => ({ value, label: effortLabel(value) }))
  }))
}

const permissionKeys = ['AREAL_HARNESS_PERMISSION_MODE', 'ASK_PERMISSIONS']

export const AREAL_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'areal',
  command: 'areal-harness',
  args: () => ['acp', '--no-session-name'],
  env: {},
  scrubEnvironment(env) {
    deleteEnvKeys(env, permissionKeys)
    return [...permissionKeys]
  },
  dialect: AREAL_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('areal')?.loginCommand ?? [],
  account: directoryAccountBinding('AREAL_HARNESS_HOME', (homePath) => join(homePath, '.areal')),
  installDirectories: ({ homePath }) =>
    process.platform === 'win32'
      ? []
      : [
          join(homePath, '.local', 'bin'),
          join('/opt', 'homebrew', 'bin'),
          join('/usr', 'local', 'bin')
        ],
  minimumVersions: ['0.1.29'],
  // A new session can start in full-access even when Orca selected Ask.
  permissionModeConfig: {
    values: { ask: 'ask', auto: 'auto', 'full-access': 'full-access' },
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    parse: parseModels,
    listingNamesConfiguredModel: true
  },
  modelConfigFiles: ({ env, homePath, directory }) => {
    const home = resolve(directory, env.AREAL_HARNESS_HOME?.trim() || join(homePath, '.areal'))
    const host = resolve(directory, env.AREAL_HARNESS_SERVICE_HOME?.trim() || home, 'host')
    return [
      resolve(directory, env.AREAL_HARNESS_CONFIG?.trim() || join(home, 'config.toml')),
      join(host, 'imports'),
      join(host, 'subscription-owners'),
      join(host, 'vault-slots')
    ]
  },
  instructions: deliverAppendSystemPromptFileInstructions,
  compaction: true,
  resumePreference: 'resume',
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['areal'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, { targetless: [], markers: ['-r', '--resume'] })
  }
}
