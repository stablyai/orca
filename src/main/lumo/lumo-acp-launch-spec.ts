import { join } from 'node:path'
import { z } from 'zod'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AcpModelConfigInput } from '../acp/discovery/acp-model-discovery-policy'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import {
  resumeInvocationFromOptions,
  titleSearchResumeAsTargetless,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { LUMO_TRANSCRIPT_IMPORT } from './lumo-transcript-import'

const modelListing = lazyZodSchema(() =>
  z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().optional(),
      description: z.string().optional()
    })
  )
)

function lumoConfigPath({ env, homePath }: AcpModelConfigInput): string {
  return join(resolveAbsoluteDirOverride(env.LUMO_HOME, join(homePath, '.lumo')), 'config.json')
}

function readLumoConfiguredModel(input: AcpModelConfigInput): string | undefined {
  const { env, configFiles } = input
  if (env.LUMO_MODEL !== undefined) {
    return env.LUMO_MODEL
  }
  const bytes = configFiles?.get(lumoConfigPath(input))
  const config = bytes && parseJsonObject(bytes.toString('utf8'))
  if (env.LUMO_PROVIDER !== undefined && env.LUMO_PROVIDER !== (config?.provider ?? 'lumo')) {
    return undefined
  }
  return typeof config?.model === 'string' ? config.model : undefined
}

function parseLumoModelListing(stdout: string): AgentSessionModelOption[] {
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
  return listing.data.map((model) => ({
    id: model.id,
    label: model.name || model.id,
    ...(model.description ? { description: model.description } : {}),
    isDefault: false,
    efforts: [],
    effortsKnown: false
  }))
}

const LUMO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['lumo'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) => {
    if (args.includes('--fork-session')) {
      return null
    }
    const normalized = args.map((arg) => arg.replace(/^-r(?=[^=])/, '--resume='))
    return titleSearchResumeAsTargetless(
      resumeInvocationFromOptions(normalized, {
        targetless: ['-c', '--continue'],
        markers: ['-r', '--resume']
      })
    )
  }
}

export const LUMO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'lumo',
  command: 'lumo',
  args: () => ['acp'],
  env: {},
  dialect: {
    normalizeToolUpdate(update) {
      if (update.status !== 'pending' || !update.content) {
        return update
      }
      return { ...update, content: update.content.filter((block) => block.type !== 'diff') }
    }
  },
  loginCommand: agentSessionSetupFor('lumo')?.loginCommand ?? [],
  account: directoryAccountBinding('LUMO_HOME', (homePath) => join(homePath, '.lumo')),
  installDirectories: ({ env, homePath }) =>
    process.platform === 'win32'
      ? [join(env.LOCALAPPDATA?.trim() || join(homePath, 'AppData', 'Local'), 'Programs', 'lumo')]
      : [join(homePath, '.local', 'bin')],
  permissionModeConfig: {
    values: { ask: 'ask', 'accept-edits': 'auto-edit', 'full-access': 'yolo' }
  },
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    parse: parseLumoModelListing,
    readConfiguredModel: readLumoConfiguredModel,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: (input) => [lumoConfigPath(input)],
  instructions: { ...deliverAppendSystemPromptFileInstructions, minimumVersion: '0.6.10' },
  transcriptImport: LUMO_TRANSCRIPT_IMPORT,
  sessionHistory: LUMO_SESSION_HISTORY,
  keepsEverySession: true
}
