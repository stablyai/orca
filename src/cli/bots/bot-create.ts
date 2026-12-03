// `orca bot create`: `--offer` shows the owner a card proposing a new bot, which creates nothing until
// they press Create bot. Without it, this machine's own CLI creates the bot outright — but only on a
// host whose owner opted in (Settings › Bots, or `orca serve --allow-cli-bot-create`); the host decides.
import * as z from 'zod'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_AGENTS, isBotAgent, type Bot, type BotAgent } from '../../shared/bot-types'
import {
  BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import { BOT_TEMPLATES, botTemplate } from '../../shared/bots/bot-templates'
import type { HandedWorkspace } from '../../shared/bots/bot-made-for-workspaces'
import { proposalCreateParams } from '../../shared/bots/bot-proposal'
import type {
  RuntimeWorktreePsSummary,
  RuntimeWorktreeRecord
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { callBots, formatBot } from './bot'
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
  params: Record<string, unknown> & { agent?: BotAgent; on?: string }
) {
  if (params.agent === undefined && params.on === undefined) {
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

/** The proposal fields `--offer` and a direct create share. `intent` picks the message a missing
 *  purpose gives, and a direct create refuses `--on`: it only ever creates on this computer. */
async function proposalFields(
  flags: Parameters<CommandHandler>[0]['flags'],
  client: RuntimeClient,
  intent: 'offer' | 'create'
) {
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
      intent === 'offer'
        ? '--offer needs --purpose: what the bot is for, in one sentence.'
        : '--purpose is required: what the bot is for, in one sentence.'
    )
  }
  const field = (name: 'watches' | 'does' | 'reports') =>
    getOptionalStringFlag(flags, name) ?? template?.[name]
  const on = flags.has('on') ? getRequiredStringFlag(flags, 'on') : undefined
  if (intent === 'create' && on !== undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'A bot can only be created from the Orca on this computer. Run this there, without --on.'
    )
  }
  const worktreeSelectors = getRepeatedStringFlag(flags, 'worktree')
  if (on !== undefined && worktreeSelectors.length > 0) {
    throw new RuntimeClientError('invalid_argument', '--on cannot be combined with --worktree.')
  }
  const worktrees = await worktreesOf(client, worktreeSelectors)
  const watches = field('watches')
  const does = field('does')
  const reports = field('reports')
  return {
    template,
    purpose,
    worktrees,
    on,
    seed: {
      purpose,
      ...(watches ? { watches } : {}),
      ...(does ? { does } : {}),
      ...(reports ? { reports } : {})
    },
    name: getOptionalStringFlag(flags, 'name') ?? template?.name
  }
}

async function offer({ flags, client, json }: Parameters<CommandHandler>[0]): Promise<void> {
  const callerSessionId = readInjectedAgentSessionId()
  if (!callerSessionId) {
    throw new RuntimeClientError('invalid_argument', "Run this from a bot's chat.")
  }
  const agent = agentFlag(getOptionalStringFlag(flags, 'agent'))
  const { template, purpose, worktrees, seed, name, on } = await proposalFields(
    flags,
    client,
    'offer'
  )
  const result = await createOffer(client, {
    callerSessionId,
    name: name ?? getRequiredStringFlag(flags, 'name'),
    purpose,
    ...(seed.watches ? { watches: seed.watches } : {}),
    ...(seed.does ? { does: seed.does } : {}),
    ...(seed.reports ? { reports: seed.reports } : {}),
    ...(template ? { templateId: template.id } : {}),
    ...(worktrees.length ? { worktrees } : {}),
    ...(agent ? { agent } : {}),
    ...(on !== undefined ? { on } : {})
  })
  printResult(result, json, (value) => value.message)
}

/** Without --offer: create the bot here. Only this machine's own CLI can, and only when the owner opted
 *  in; the host refuses everything else with the propose-one message, so nothing is decided here. */
async function create({ flags, client, json }: Parameters<CommandHandler>[0]): Promise<void> {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'A bot can only be created from the Orca on this computer. Run this there, without --environment.'
    )
  }
  const { template, purpose, worktrees, seed, name } = await proposalFields(flags, client, 'create')
  const agent = agentFlag(getOptionalStringFlag(flags, 'agent'))
  // The same request the New bot dialog and an accepted card send, so the CLI invents no field.
  const params = proposalCreateParams(
    {
      name: name ?? getRequiredStringFlag(flags, 'name'),
      purpose,
      ...(seed.watches ? { watches: seed.watches } : {}),
      ...(seed.does ? { does: seed.does } : {}),
      ...(seed.reports ? { reports: seed.reports } : {}),
      ...(template ? { templateId: template.id, mascot: template.mascot } : {})
    },
    agent ?? 'claude',
    { templatePackages: true }
  )
  const result = await callBots<{ bot: Bot }>(client, 'bots.create', {
    ...params,
    ...(worktrees.length ? { handOff: worktrees } : {})
  })
  printResult(result, json, (value) => `Created ${formatBot(value.bot)}`)
}

export const BOT_CREATE_HANDLERS: Record<string, CommandHandler> = {
  'bot create': async (context) => {
    // `--offer` proposes one to the owner; without it the host decides whether this CLI may create one.
    if (context.flags.has('offer')) {
      await offer(context)
      return
    }
    await create(context)
  }
}
