// `orca bot delete --offer`: the host builds the delete impact, fingerprints it, and puts an
// owner-approved card in the bot's chat. `bots.delete` refuses agents and checks the fingerprint
// again, so only the owner's press can delete and a stale card cannot cross unseen changes.
import { createHash, randomUUID } from 'node:crypto'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BOT_ITEM_OPEN_STATUSES } from '../../../../shared/bots/bot-items'
import type { Bot } from '../../../../shared/bot-types'
import {
  BOT_DELETE_OFFER_MAX_ITEMS,
  BOT_DELETE_OFFER_MAX_WORKERS,
  BOT_DELETE_OFFER_MAX_WORKTREES,
  botDeleteOfferBody,
  type BotDeleteOffer
} from '../../../../shared/bots/bot-delete-offer'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  BotDeleteOfferRequest,
  type BotDeleteOfferParams
} from '../../../../shared/rpc-contract/bots-params'
import { botHomeFolder } from '../../../bots/bot-home'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { defineMethod, InvalidArgumentError } from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { readBotChats } from './bots-chats'

const WORKTREE_PS_LIMIT = 2000

type BotDeleteImpact = Omit<BotDeleteOffer, 'offerId' | 'createdAt'>

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableValue)
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, stableValue(entry)])
    )
  }
  return value
}

function fingerprint(input: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableValue(input)))
    .digest('hex')
    .slice(0, 24)
}

/** The impact and fingerprint of deleting `bot`; reads fail closed into the coverage block. */
export async function readBotDeleteImpact(
  runtime: Pick<
    OrcaRuntimeService,
    | 'getWorktreePs'
    | 'botWork'
    | 'botItems'
    | 'ensureStructuredAgentSessionHost'
    | 'getOrchestrationDb'
    | 'lookAround'
  >,
  bot: Bot,
  deleteHome: boolean
): Promise<BotDeleteImpact> {
  const coverage: BotDeleteImpact['coverage'] = {
    chats: false,
    worktrees: false,
    workers: false,
    items: false,
    worktreesComplete: false,
    missing: []
  }
  let chats = { open: 0, closed: 0 }
  const chatKeys: string[] = []
  try {
    const rows = await readBotChats(runtime, bot, null, true)
    const open = rows.filter((row) => !row.closed)
    chats = { open: open.length, closed: rows.length - open.length }
    chatKeys.push(
      ...rows
        .map(
          (row) =>
            `${row.id}:${row.closed ? 'closed' : 'open'}:${row.lastActivityAt}:${row.lastAsked ?? ''}:${row.lastSaid ?? ''}`
        )
        .sort()
    )
    coverage.chats = true
  } catch {
    coverage.missing.push('chats')
  }

  let worktrees: BotDeleteImpact['worktrees'] = []
  let worktreeKeys: string[] = []
  try {
    const listing = await runtime.getWorktreePs(WORKTREE_PS_LIMIT, false, false)
    const all = listing.worktrees.filter((row) => row.bot === bot.name && !row.botHome)
    const rows = all.slice(0, BOT_DELETE_OFFER_MAX_WORKTREES)
    const omitted = (listing.hostScope?.omittedHostIds ?? []).filter(
      (hostId) => parseExecutionHostId(hostId)?.kind === 'runtime'
    )
    worktrees = rows.map((row) => {
      const agent = [...row.agents].sort(
        (left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
      )[0]
      return {
        id: row.worktreeId,
        name: row.displayName,
        path: row.path,
        branch: row.branch.replace(/^refs\/heads\//, ''),
        agent: agent ? `${agent.state}${agent.agentType ? ` (${agent.agentType})` : ''}` : null,
        terminals: row.liveTerminalCount,
        active: Boolean(agent) || row.liveTerminalCount > 0
      }
    })
    worktreeKeys = rows
      .map(
        (row) =>
          `${row.worktreeId}:${row.branch}:${row.liveTerminalCount}:${row.agents
            .map((agent) => `${agent.paneKey}:${agent.state}:${agent.updatedAt}`)
            .sort()
            .join(',')}`
      )
      .sort()
    coverage.worktrees = true
    coverage.worktreesComplete =
      !listing.truncated && omitted.length === 0 && all.length <= BOT_DELETE_OFFER_MAX_WORKTREES
    if (listing.truncated) {
      coverage.missing.push('worktrees (listing truncated)')
    }
    if (omitted.length > 0) {
      coverage.missing.push(`worktrees (unread hosts: ${omitted.join(', ')})`)
    }
    if (all.length > BOT_DELETE_OFFER_MAX_WORKTREES) {
      coverage.missing.push('worktrees (too many to show)')
    }
  } catch {
    coverage.missing.push('worktrees')
  }

  let workers: BotDeleteImpact['workers'] = []
  let workerKeys: string[] = []
  try {
    const rows = await runtime.botWork.list(bot.id)
    workers = rows.slice(0, BOT_DELETE_OFFER_MAX_WORKERS).map((row) => ({
      id: row.id,
      title: row.title,
      state: row.idle ? 'idle' : (row.state ?? 'unknown'),
      workspace: row.workspace
    }))
    workerKeys = rows.map((row) => `${row.id}:${row.state}:${row.idle === true}`).sort()
    // Unknown liveness means the worker list cannot be trusted for the stale check.
    coverage.workers =
      rows.length <= BOT_DELETE_OFFER_MAX_WORKERS &&
      rows.every((row) => row.state !== null && row.state !== 'unverifiable')
    if (!coverage.workers) {
      coverage.missing.push('workers (unknown state or too many)')
    }
  } catch {
    coverage.missing.push('workers')
  }

  let items: BotDeleteImpact['items'] = []
  let itemKeys: string[] = []
  try {
    const store = runtime.botItems.store()
    const page = await store?.list({
      botId: bot.id,
      statuses: BOT_ITEM_OPEN_STATUSES,
      limit: BOT_DELETE_OFFER_MAX_ITEMS + 1
    })
    const all = page?.items ?? []
    items = all.slice(0, BOT_DELETE_OFFER_MAX_ITEMS).map((item) => ({
      number: item.number,
      title: item.title,
      status: item.status
    }))
    itemKeys = all.map((item) => `${item.number}:${item.status}:${item.updatedAt}`).sort()
    coverage.items = page !== null && page !== undefined && all.length <= BOT_DELETE_OFFER_MAX_ITEMS
    if (!coverage.items) {
      coverage.missing.push('open items (unread or too many)')
    }
  } catch {
    coverage.missing.push('open items')
  }

  const homePath = botHomeFolder(bot)
  const body = {
    botId: bot.id,
    botName: bot.name,
    hostId: bot.hostId,
    deleteHome,
    homePath,
    worktrees,
    workers,
    items,
    chats,
    coverage,
    fingerprint: fingerprint({
      record: bot,
      deleteHome,
      homePath,
      worktrees,
      workers,
      items,
      chats,
      chatKeys,
      worktreeKeys,
      workerKeys,
      itemKeys,
      coverage
    })
  }
  return body
}

export const BOT_DELETE_OFFER_METHOD = defineMethod({
  name: 'bots.deleteOffer',
  permission: 'workspace',
  share: 'not-shared',
  params: BotDeleteOfferRequest,
  handler: async (params: BotDeleteOfferParams, { runtime }) => {
    runtime.bots.assertEnabled()
    const caller = params.callerSessionId
      ? botOfSession(runtime.bots, params.callerSessionId)
      : null
    if (!caller) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
    if (!bot) {
      throw new InvalidArgumentError('No bot with that id is here.')
    }
    const host = getStructuredAgentSessionHost()
    const chat = await host?.captureAgentStartDestination(params.callerSessionId!)
    if (!host || !chat) {
      throw new InvalidArgumentError('Run this from your chat in Orca.')
    }
    const impact = await readBotDeleteImpact(runtime, bot, params.deleteHome === true)
    const offer: BotDeleteOffer = {
      ...impact,
      offerId: randomUUID(),
      createdAt: Date.now()
    }
    const appended = await host.appendAgentStart(
      chat,
      {
        body: botDeleteOfferBody(offer),
        messageId: `bot-delete-offer:${offer.offerId}`
      },
      offer.createdAt
    )
    if (!appended) {
      throw new InvalidArgumentError('Your asking chat changed before the card could be shown.')
    }
    return {
      offered: true,
      offerId: offer.offerId,
      fingerprint: offer.fingerprint,
      message: `Your owner now sees a delete card for ${bot.name}. Nothing is deleted until they press Delete bot.`
    }
  }
})
