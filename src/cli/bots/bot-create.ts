// `orca bot create --offer`: shows the owner a card proposing a new bot, which creates nothing until
// they press Create bot. Creating a bot is the owner's, in Orca.
import * as z from 'zod'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_AGENTS, isBotAgent, type BotAgent } from '../../shared/bot-types'
import {
  BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import { applyBotAgentSetupEdit } from './bot-agent-setup-edit'
import { BOT_TEMPLATES, botTemplate } from '../../shared/bots/bot-templates'
import { BOT_SQUAD_MAX_MEMBERS, type BotSquad } from '../../shared/bots/bot-squads'
import {
  formatBotSquadSelectorError,
  resolveBotSquadSelector
} from '../../shared/bots/bot-squad-selector'
import type { HandedWorkspace } from '../../shared/bots/bot-made-for-workspaces'
import type {
  RuntimeWorktreePsSummary,
  RuntimeWorktreeRecord
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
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
import { callBots } from './bot'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'
import { readWorktreePsAcrossServers } from '../workspaces/worktree-ps-fleet'

/** The listed row a selector names, when exactly one does. */
function rowFor(
  rows: RuntimeWorktreePsSummary[],
  selector: string
): RuntimeWorktreePsSummary | undefined {
  const value = selector.replace(/^(id|name):/, '')
  const matches = rows.filter((row) =>
    selector.startsWith('id:')
      ? row.worktreeId === value
      : selector.startsWith('name:')
        ? row.displayName === value
        : row.worktreeId === value || row.displayName === value
  )
  return matches.length === 1 ? matches[0] : undefined
}

async function worktreesOf(client: RuntimeClient, selectors: string[]): Promise<HandedWorkspace[]> {
  if (selectors.length === 0) {
    return []
  }
  // Listed rows cover paired servers too; anything else is resolved here.
  const rows = (
    await readWorktreePsAcrossServers(
      client,
      { limit: WORKTREE_PS_SINCE_READ_LIMIT },
      undefined,
      false
    )
  ).result.worktrees
  const found: HandedWorkspace[] = []
  for (const selector of selectors) {
    const row = rowFor(rows, selector)
    const record = row
      ? { id: row.worktreeId, displayName: row.displayName }
      : (
          await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
            worktree: selector
          })
        ).result.worktree
    if (!found.some((entry) => entry.id === String(record.id))) {
      found.push({ id: String(record.id), name: String(record.displayName || selector) })
    }
  }
  return found
}

const OfferHostStatus = z.object({ capabilities: z.array(z.string()).optional() })

function agentFlag(value: string | undefined): BotAgent | undefined {
  if (value !== undefined && !isBotAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  return value
}

function createOffer(
  client: RuntimeClient,
  params: Record<string, unknown> & { agent?: BotAgent; launch?: BotLaunch; on?: string }
) {
  if (params.agent === undefined && params.launch === undefined && params.on === undefined) {
    return callBots<{ offered: boolean; message: string }>(client, 'bots.createOffer', params)
  }
  return client.call<{ offered: boolean; message: string }>('bots.createOffer', params, {
    requestSelection: {
      paramsForStatus: (raw) => {
        const status = OfferHostStatus.safeParse(raw)
        if (!status.success) {
          throw new RuntimeClientError(
            'invalid_runtime_response',
            'The Orca host returned an invalid status response.'
          )
        }
        if (
          params.on !== undefined &&
          !status.data.capabilities?.includes(BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'The Orca running this chat can’t put a server on a bot offer yet. Update Orca there before using --on.'
          )
        }
        if (
          params.launch !== undefined &&
          !status.data.capabilities?.includes(BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca can’t put a model or effort on a card yet. Update Orca, or leave out --model and --effort.'
          )
        }
        if (
          params.agent !== undefined &&
          !status.data.capabilities?.includes(BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca can’t put an agent on a card yet. Update Orca, or leave out --agent.'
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
  const squadSelector = getPresentStringFlag(flags, 'squad')
  if (on !== undefined && squadSelector !== undefined) {
    throw new RuntimeClientError('invalid_argument', '--on cannot be combined with --squad.')
  }
  const worktrees = await worktreesOf(client, worktreeSelectors)
  let squadId: string | undefined
  if (squadSelector !== undefined) {
    const squadsRes = await callBots<{ squads: BotSquad[] }>(client, 'bots.squads.list')
    const resolved = resolveBotSquadSelector(squadsRes.result.squads, squadSelector)
    if (!resolved.ok) {
      throw new RuntimeClientError(
        'invalid_argument',
        formatBotSquadSelectorError(squadSelector, resolved)
      )
    }
    if (resolved.squad.memberKeys.length >= BOT_SQUAD_MAX_MEMBERS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Squad "${resolved.squad.name}" already has the maximum of ${BOT_SQUAD_MAX_MEMBERS} members`
      )
    }
    squadId = resolved.squad.id
  }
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
    ...(squadId ? { squadId } : {}),
    ...(agent ? { agent } : {}),
    ...(launch ? { launch } : {}),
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
