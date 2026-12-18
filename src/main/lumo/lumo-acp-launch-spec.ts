import { join } from 'node:path'
import { z } from 'zod'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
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
    return titleSearchResumeAsTargetless(
      resumeInvocationFromOptions(args, {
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
    listingNamesConfiguredModel: false
  },
  instructions: deliverAppendSystemPromptFileInstructions,
  transcriptImport: LUMO_TRANSCRIPT_IMPORT,
  sessionHistory: LUMO_SESSION_HISTORY,
  keepsEverySession: true
}
