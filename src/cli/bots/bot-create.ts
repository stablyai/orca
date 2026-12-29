// `orca bot create --offer`: shows the owner a card proposing a new bot, which creates nothing until
// they press Create bot. Creating a bot is the owner's, in Orca.
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_AGENTS, isBotAgent, type BotAgent } from '../../shared/bot-types'
import {
  AGENT_CHAT_PERMISSION_MODES,
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-values'
import {
  BOTS_CREATE_OFFER_ACCESS_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import { applyBotAgentSetupEdit } from './bot-agent-setup-edit'
import { BOT_TEMPLATES, botTemplate } from '../../shared/bots/create/bot-templates'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { callBots } from './bot-client'
import { handedWorkspacesOf } from './bot-create-workspaces'

function parseHostStatusCapabilities(raw: unknown): readonly string[] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  if (!('capabilities' in raw) || raw.capabilities === undefined) {
    return []
  }
  if (!Array.isArray(raw.capabilities)) {
    return null
  }
  const result: string[] = []
  for (let i = 0; i < raw.capabilities.length; i += 1) {
    const entry: unknown = raw.capabilities[i]
    if (typeof entry !== 'string') {
      return null
    }
    result.push(entry)
  }
  return result
}

function agentFlag(value: string | undefined): BotAgent | undefined {
  if (value !== undefined && !isBotAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  return value
}

function permissionFlag(value: string | undefined): AgentChatPermissionMode | undefined {
  if (value !== undefined && !isAgentChatPermissionMode(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--permission is one of: ${AGENT_CHAT_PERMISSION_MODES.join(', ')}`
    )
  }
  return value
}

function createOffer(client: RuntimeClient, params: RpcSendParams<'bots.createOffer'>) {
  const access = params.permissionMode !== undefined || params.project !== undefined
  if (!access && !params.agent && !params.launch && params.on === undefined) {
    return callBots(client, 'bots.createOffer', params)
  }
  return client.call('bots.createOffer', params, {
    requestSelection: {
      paramsForStatus: (raw) => {
        const capabilities = parseHostStatusCapabilities(raw)
        if (capabilities === null) {
          throw new RuntimeClientError(
            'invalid_runtime_response',
            'The Orca host returned an invalid status response.'
          )
        }
        if (
          params.on !== undefined &&
          !capabilities.includes(BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'The Orca running this chat can’t put a server on a bot offer yet. Update Orca there before using --on.'
          )
        }
        if (
          params.launch !== undefined &&
          !capabilities.includes(BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca can’t put a model or effort on a card yet. Update Orca, or leave out --model and --effort.'
          )
        }
        if (
          params.agent !== undefined &&
          !capabilities.includes(BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca can’t put an agent on a card yet. Update Orca, or leave out --agent.'
          )
        }
        if (access && !capabilities.includes(BOTS_CREATE_OFFER_ACCESS_RUNTIME_CAPABILITY)) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca can’t put a permission or project on a card yet. Update Orca, or leave out --permission and --project.'
          )
        }
        return params
      }
    }
  })
}

async function offer({ flags, client, json }: Parameters<CommandHandler>[0]): Promise<void> {
  const callerSessionId = readInjectedAgentSessionId()
  if (!callerSessionId) {
    throw new RuntimeClientError('invalid_argument', "Run this from a bot's chat.")
  }
  const agent = agentFlag(getOptionalStringFlag(flags, 'agent'))
  const model = getPresentStringFlag(flags, 'model')
  const effort = getPresentStringFlag(flags, 'effort')
  if (model?.trim() === '' || effort?.trim() === '') {
    throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
  }
  const launch =
    model !== undefined || effort !== undefined
      ? applyBotAgentSetupEdit({ agent }, { kind: 'set', model, effort })?.launch
      : undefined
  const on = flags.has('on') ? getRequiredStringFlag(flags, 'on') : undefined
  const permissionMode = permissionFlag(getPresentStringFlag(flags, 'permission'))
  const project = getPresentStringFlag(flags, 'project')
  const templateId = getOptionalStringFlag(flags, 'template')
  const template = templateId === undefined ? null : botTemplate(templateId)
  if (templateId !== undefined && !template) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--template is one of: ${BOT_TEMPLATES.map((entry) => entry.id).join(', ')}`
    )
  }
  const purpose = getOptionalStringFlag(flags, 'purpose') ?? template?.line
  if (!purpose) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--offer needs --purpose: what the bot is for, in one sentence.'
    )
  }
  const field = (name: 'watches' | 'does' | 'reports') =>
    getOptionalStringFlag(flags, name) ?? template?.[name]
  const worktreeSelectors = getRepeatedStringFlag(flags, 'worktree')
  if (on !== undefined && worktreeSelectors.length > 0) {
    throw new RuntimeClientError('invalid_argument', '--on cannot be combined with --worktree.')
  }
  const worktrees = await handedWorkspacesOf(client, worktreeSelectors)
  const watches = field('watches')
  const does = field('does')
  const reports = field('reports')
  const result = await createOffer(client, {
    callerSessionId,
    name:
      getOptionalStringFlag(flags, 'name') ??
      template?.name ??
      getRequiredStringFlag(flags, 'name'),
    purpose,
    ...(watches ? { watches } : {}),
    ...(does ? { does } : {}),
    ...(reports ? { reports } : {}),
    ...(template ? { templateId: template.id } : {}),
    ...(worktrees.length ? { worktrees } : {}),
    ...(agent ? { agent } : {}),
    ...(launch ? { launch } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(project ? { project } : {}),
    ...(on !== undefined ? { on } : {})
  })
  printResult(result, json, (value) => value.message)
}

export const BOT_CREATE_HANDLERS: Record<string, CommandHandler> = {
  'bot create': async (context) => {
    // Only the owner creates a bot, in Orca; from the CLI a bot can only propose one.
    if (!context.flags.has('offer')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'A bot can’t create a bot. Propose one with --offer; your owner creates it from the card.'
      )
    }
    await offer(context)
  }
}
