// `orca bot create --offer`: shows the owner a card proposing a new bot, which creates nothing until
// they press Create bot. Without --offer, creates the bot directly when the local host opts in
// (desktop Settings › Bots or `orca serve --allow-cli-bot-create`).
import * as z from 'zod'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_AGENTS, isBotAgent, type BotAgent } from '../../shared/bot-types'
import {
  BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import { proposalCreateParams, type BotProposal } from '../../shared/bots/bot-proposal'
import { applyBotAgentSetupEdit } from './bot-agent-setup-edit'
import { BOT_TEMPLATES, botTemplate, type BotTemplate } from '../../shared/bots/bot-templates'
import type { HandedWorkspace } from '../../shared/bots/bot-made-for-workspaces'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import type {
  RuntimeWorktreePsResult,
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

function isPairedServerHostId(hostId: string | undefined): boolean {
  return hostId !== undefined && parseExecutionHostId(hostId)?.kind === 'runtime'
}

async function worktreesOf(
  client: RuntimeClient,
  selectors: string[],
  options: { localOnly?: boolean } = {}
): Promise<HandedWorkspace[]> {
  if (selectors.length === 0) {
    return []
  }
  // Offer cards can reference paired-server rows; direct creation runs against the local host only
  // and passes hostless workspace ids, so keep it scoped to this host's own workspaces.
  const rows = options.localOnly
    ? (
        await client.call<RuntimeWorktreePsResult>('worktree.ps', {
          limit: WORKTREE_PS_SINCE_READ_LIMIT
        })
      ).result.worktrees
    : (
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
    if (options.localOnly && isPairedServerHostId(row?.identity?.executionHostId ?? row?.hostId)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Direct \`orca bot create\` only accepts workspaces on this local Orca host; "${selector}" is on a paired server (use \`--offer\` instead).`
      )
    }
    const record = row
      ? { id: row.worktreeId, displayName: row.displayName }
      : (
          await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
            worktree: selector
          })
        ).result.worktree
    if (
      options.localOnly &&
      !row &&
      'hostId' in record &&
      isPairedServerHostId(record.identity?.executionHostId ?? record.hostId)
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Direct \`orca bot create\` only accepts workspaces on this local Orca host; "${selector}" is on a paired server (use \`--offer\` instead).`
      )
    }
    if (!found.some((entry) => entry.id === String(record.id))) {
      found.push({ id: String(record.id), name: String(record.displayName || selector) })
    }
  }
  return found
}

const OfferHostStatus = z.object({ capabilities: z.array(z.string()).optional() })

type ResolvedBotSpec = {
  name: string
  purpose: string
  watches?: string
  does?: string
  reports?: string
  template: BotTemplate | null
}

function agentFlag(value: string | undefined): BotAgent | undefined {
  if (value !== undefined && !isBotAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  return value
}

function resolveBotSpec(
  flags: Map<string, string | boolean>,
  options: { offer: boolean }
): ResolvedBotSpec {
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
      options.offer
        ? '--offer needs --purpose: what the bot is for, in one sentence.'
        : 'Missing required --purpose: what the bot is for, in one sentence (or pass --template).'
    )
  }
  const field = (name: 'watches' | 'does' | 'reports') =>
    getOptionalStringFlag(flags, name) ?? template?.[name]
  const watches = field('watches')
  const does = field('does')
  const reports = field('reports')
  return {
    name:
      getOptionalStringFlag(flags, 'name') ??
      template?.name ??
      getRequiredStringFlag(flags, 'name'),
    purpose,
    ...(watches ? { watches } : {}),
    ...(does ? { does } : {}),
    ...(reports ? { reports } : {}),
    template
  }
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
  const { name, purpose, watches, does, reports, template } = resolveBotSpec(flags, { offer: true })
  const worktreeSelectors = getRepeatedStringFlag(flags, 'worktree')
  if (on !== undefined && worktreeSelectors.length > 0) {
    throw new RuntimeClientError('invalid_argument', '--on cannot be combined with --worktree.')
  }
  const worktrees = await worktreesOf(client, worktreeSelectors)
  const result = await createOffer(client, {
    callerSessionId,
    name,
    purpose,
    ...(watches ? { watches } : {}),
    ...(does ? { does } : {}),
    ...(reports ? { reports } : {}),
    ...(template ? { templateId: template.id } : {}),
    ...(worktrees.length ? { worktrees } : {}),
    ...(agent ? { agent } : {}),
    ...(launch ? { launch } : {}),
    ...(on !== undefined ? { on } : {})
  })
  printResult(result, json, (value) => value.message)
}

/** Without --offer: creates the bot outright. Only a host with local CLI bot creation enabled
 *  (desktop Settings › Bots or `orca serve --allow-cli-bot-create`) accepts it, and only from its
 *  own machine's CLI; anywhere else `bots.create` refuses with the propose-one message. */
async function create({ flags, client, json }: Parameters<CommandHandler>[0]): Promise<void> {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      "Direct `orca bot create` only runs against this machine's local Orca; a paired CLI cannot create bots directly. Use `--environment local` on that machine or propose one with `--offer`."
    )
  }
  if (flags.has('on') || flags.has('model') || flags.has('effort')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--on, --model, and --effort apply only with --offer.'
    )
  }
  const explicitAgent = agentFlag(getOptionalStringFlag(flags, 'agent'))
  const { name, purpose, watches, does, reports, template } = resolveBotSpec(flags, {
    offer: false
  })
  const worktrees = await worktreesOf(client, getRepeatedStringFlag(flags, 'worktree'), {
    localOnly: true
  })
  const resolvedAgent =
    explicitAgent ??
    (await callBots<{ defaultAgent?: BotAgent }>(client, 'bots.agentChoices')).result.defaultAgent
  if (!resolvedAgent) {
    throw new RuntimeClientError(
      'invalid_argument',
      'No default bot agent is ready on this host; pass --agent <agent>.'
    )
  }
  const proposal: BotProposal = {
    name,
    purpose,
    ...(watches ? { watches } : {}),
    ...(does ? { does } : {}),
    ...(reports ? { reports } : {}),
    ...(template ? { templateId: template.id, mascot: template.mascot } : {}),
    ...(worktrees.length ? { worktrees } : {})
  }
  const result = await callBots<{ bot: { id: string; name: string; folder: string } }>(
    client,
    'bots.create',
    proposalCreateParams(proposal, resolvedAgent, { templatePackages: true })
  )
  printResult(result, json, ({ bot }) => `Created ${bot.name} (${bot.id}) in ${bot.folder}`)
}

export const BOT_CREATE_HANDLERS: Record<string, CommandHandler> = {
  'bot create': async (context) => {
    // A bot only proposes one (--offer); the owner creates it in Orca, or this machine's own CLI
    // does when enabled via Settings › Bots or `orca serve --allow-cli-bot-create`.
    await (context.flags.has('offer') ? offer(context) : create(context))
  }
}
