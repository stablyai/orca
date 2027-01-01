// Target chat resolution, sibling-chat boundary validation, and optional item ownership transfer
// for one-way same-bot chat handovers.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { botOfAddress, parseBotAddress } from '#shared/bot-roster'
import type { Bot } from '#shared/bot-types'
import { botHome, botHomeKey, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botItemEventId } from '#shared/bots/items/bot-items'
import type { OrchestrationHandoverTransferredItem } from '#shared/orchestration/mailbox/orchestration-send-result'
import { botHomeOfChat } from '../../../../../bots/access/bot-conversation-acts-for'
import { requireStructuredHost } from '../../../../../bots/chats/bot-chat-session'
import { isBotOwnChat } from '../../../../../bots/chats/bot-own-chat'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import {
  claimTakenOverItemUploads,
  itemCommentUploads
} from '../../../../../bots/items/bot-item-attachment-claims'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import type { BotItemBotActor } from '../../../../../bots/items/bot-items-input'
import type { BotItemEventRecord, BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import { assertBotItemOwnerWrite } from '../../../../../bots/items/bot-items-tables'
import { botNotFound } from '../../../../../bots/requests/bot-request-policy'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../core'
import { botChatMailReachNow } from '../../bots/chats/chat-reach'
import { resolveItem } from '../../bots/items/write-support'
import { BOT_NEW_CHAT } from './bot-chat-address'
import type { HandoverCheckpointItem } from './bot-chat-handover-checkpoint'
import {
  handoverChatTitle,
  handoverReassignNote,
  type HandoverItemSummary
} from './bot-chat-handover-format'

export type AuthorizedHandoverSource = {
  bot: Bot
  sessionId: OrcaSessionId
  chatId: string
  chatTitle: string | null
  homeOf: BotHomeOf
  actor: BotItemBotActor
  rootOf: (id: string) => string
}

export type PlannedHandoverTarget =
  | { kind: 'new'; title: string }
  | { kind: 'home-deferred' }
  | { kind: 'existing'; chatId: string; sessionId: string; title: string | null }

type ValidatedHandoverItem = {
  record: BotItemRecord
  summary: HandoverItemSummary
}

export const HANDOVER_NOTHING_SENT = { effectsApplied: false } as const

function parseChatReference(raw: string): OrcaSessionId | null {
  const stripped = raw.startsWith('chat:') ? raw.slice('chat:'.length) : raw
  return parseOrcaSessionAddress(stripped) ?? (isOrcaSessionId(stripped) ? stripped : null)
}

async function assertTargetWritable(context: RpcContext, sessionId: string): Promise<void> {
  const host = await requireStructuredHost(context.runtime)
  if (host.deps.store.selectWritableRecord(sessionId).kind !== 'writable') {
    throw new OrchestrationError(
      'bot_chat_unavailable',
      `Target chat ${sessionId} is not writable right now. Nothing was sent.`,
      HANDOVER_NOTHING_SENT
    )
  }
}

async function resolveDefaultHomeTarget(
  context: RpcContext,
  source: AuthorizedHandoverSource
): Promise<PlannedHandoverTarget> {
  const savedHome = botHome(source.bot, source.homeOf)
  if (savedHome && source.rootOf(savedHome) === source.chatId) {
    throw new OrchestrationError(
      'bot_self',
      'You are already in that chat; nothing was handed over. Pick another of your chats with --chat <id> (`orca bot chats` lists them) or --chat new.',
      HANDOVER_NOTHING_SENT
    )
  }
  if (!savedHome || !isOrcaSessionId(savedHome)) {
    return { kind: 'home-deferred' }
  }
  const homeRoot = source.rootOf(savedHome)
  const reach = botChatMailReachNow(context.runtime, source.bot, homeRoot)
  if (reach.kind !== 'reachable') {
    return { kind: 'home-deferred' }
  }
  await assertTargetWritable(context, reach.sessionId)
  return { kind: 'existing', chatId: homeRoot, sessionId: reach.sessionId, title: reach.title }
}

async function resolveExistingSiblingChat(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  rawSessionId: OrcaSessionId,
  label: string
): Promise<PlannedHandoverTarget> {
  const { runtime } = context
  if (isBotGroupMemberSession(rawSessionId)) {
    throw new OrchestrationError(
      'invalid_argument',
      'One-way handover cannot target a group room chat. Nothing was sent.',
      HANDOVER_NOTHING_SENT
    )
  }
  const targetBot = botOfSession(runtime.parts.bots.records, rawSessionId)
  if (!targetBot) {
    throw new OrchestrationError(
      'bot_chat_not_found',
      `${source.bot.name} has no chat ${label}. Nothing was sent.`,
      HANDOVER_NOTHING_SENT
    )
  }
  if (targetBot.id !== source.bot.id) {
    throw new OrchestrationError(
      'forbidden',
      `One-way handover only moves work between chats of the same bot (${source.bot.name}), not ${targetBot.name}'s chat. Use --type handoff or --type question instead. Nothing was sent.`,
      HANDOVER_NOTHING_SENT
    )
  }
  const targetChatId = source.rootOf(rawSessionId)
  if (targetChatId === source.chatId) {
    throw new OrchestrationError(
      'bot_self',
      'You are already in that chat; nothing was handed over. Pick another of your chats with --chat <id> (`orca bot chats` lists them) or --chat new.',
      HANDOVER_NOTHING_SENT
    )
  }
  const targetHome = botHomeOfChat(runtime, source.bot, targetChatId)
  if (botHomeKey(targetHome) !== botHomeKey(source.homeOf)) {
    throw new OrchestrationError(
      'forbidden',
      "One-way handover cannot cross between chats belonging to different people's scopes. Nothing was sent.",
      HANDOVER_NOTHING_SENT
    )
  }
  const store = readAgentSessionRecordStore()
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const targetRecord = store?.getRecord(rawSessionId) ?? store?.getRecord(targetChatId) ?? null
  if (!store || !targetRecord || !isBotOwnChat(targetRecord, db, store)) {
    throw new OrchestrationError(
      'invalid_argument',
      'One-way handover can only target another of this bot’s own chats, not an ephemeral worker. Nothing was sent.',
      HANDOVER_NOTHING_SENT
    )
  }
  const reach = botChatMailReachNow(runtime, source.bot, targetChatId)
  if (reach.kind === 'closed') {
    throw new OrchestrationError(
      'bot_chat_closed',
      `Chat ${targetChatId} is closed. Reopen it with \`orca bot chats open ${targetChatId}\` or pick an open chat before handing over. Nothing was sent.`,
      HANDOVER_NOTHING_SENT
    )
  }
  if (reach.kind !== 'reachable') {
    throw new OrchestrationError(
      'bot_chat_unavailable',
      `Chat ${targetChatId} is not available to receive a handover. Nothing was sent.`,
      HANDOVER_NOTHING_SENT
    )
  }
  await assertTargetWritable(context, reach.sessionId)
  return { kind: 'existing', chatId: targetChatId, sessionId: reach.sessionId, title: reach.title }
}

export async function resolveHandoverTarget(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  params: { to?: string; chat?: string; subject: string }
): Promise<PlannedHandoverTarget> {
  const { runtime } = context
  const to = params.to?.trim() ?? ''
  const botName = parseBotAddress(to)
  if (botName !== null) {
    const bots = runtime.parts.bots.records.list()
    const targetBot = botOfAddress(bots, botName)
    if (!targetBot) {
      const refusal = botNotFound(botName, bots)
      throw new OrchestrationError(refusal.code, refusal.message, HANDOVER_NOTHING_SENT)
    }
    if (targetBot.id !== source.bot.id) {
      throw new OrchestrationError(
        'forbidden',
        `One-way handover only moves work between chats of the same bot (${source.bot.name}), not ${targetBot.name}. Use --type handoff or --type question for another bot. Nothing was sent.`,
        HANDOVER_NOTHING_SENT
      )
    }
    if (params.chat === BOT_NEW_CHAT) {
      return { kind: 'new', title: handoverChatTitle(params.subject) }
    }
    if (params.chat === undefined) {
      return resolveDefaultHomeTarget(context, source)
    }
    const parsed = parseChatReference(params.chat)
    if (!parsed) {
      throw new OrchestrationError(
        'bot_chat_not_found',
        `${source.bot.name} has no chat ${params.chat}. Nothing was sent.`,
        HANDOVER_NOTHING_SENT
      )
    }
    return resolveExistingSiblingChat(context, source, parsed, params.chat)
  }
  const sessionId = parseOrcaSessionAddress(to)
  if (!sessionId) {
    throw new OrchestrationError(
      'invalid_argument',
      '--type handover requires --to bot:<name> [--chat <id|new>] or --to orca_session_id:<chat_id>. Nothing was sent.',
      HANDOVER_NOTHING_SENT
    )
  }
  return resolveExistingSiblingChat(context, source, sessionId, to)
}

export async function validateHandoverItem(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  itemRef: string | undefined
): Promise<ValidatedHandoverItem | null> {
  if (itemRef === undefined) {
    return null
  }
  const store = context.runtime.parts.bots.botItems.store()
  try {
    const record = await resolveItem(store, itemRef)
    assertBotItemOwnerWrite(record, source.actor)
    if (record.assigneeKind === 'owner') {
      throw new OrchestrationError(
        'not_owner',
        `Item ${record.number} is currently assigned to your owner, so it cannot be handed over between chats. Nothing was sent.`,
        HANDOVER_NOTHING_SENT
      )
    }
    if (
      source.homeOf !== 'owner' &&
      (record.actsForAccounts === null || !record.actsForAccounts.includes(source.homeOf.accountId))
    ) {
      throw new OrchestrationError(
        'forbidden',
        `Item ${record.number} does not belong to this person's scope. Nothing was sent.`,
        HANDOVER_NOTHING_SENT
      )
    }
    const links = await store.links(record.uid)
    return {
      record,
      summary: {
        number: record.number,
        title: record.title,
        status: record.status,
        links: links.map(({ kind, ref }) => ({ kind, ref }))
      }
    }
  } catch (error) {
    if (error instanceof OrchestrationError) {
      throw error
    }
    if (error instanceof BotItemError) {
      throw new OrchestrationError(
        error.code,
        `${error.message} Nothing was sent.`,
        HANDOVER_NOTHING_SENT
      )
    }
    throw error
  }
}

export type HandoverItemTransferSource = Pick<
  AuthorizedHandoverSource,
  'bot' | 'chatId' | 'chatTitle' | 'actor' | 'rootOf'
>

const READ_ONLY_REASSIGN_PAGE_SIZE = 100
const READ_ONLY_REASSIGN_MAX_PAGES = 20

function matchesCommittedHandoverReassign(
  event: BotItemEventRecord,
  operationId: string,
  botId: string,
  targetChatId: string
): boolean {
  if (event.kind !== 'reassigned') {
    return false
  }
  const { data } = event
  if (data.handoverOperationId !== operationId || data.toChatId !== targetChatId) {
    return false
  }
  const to = data.to
  return Boolean(
    to &&
    typeof to === 'object' &&
    !Array.isArray(to) &&
    'kind' in to &&
    to.kind === 'bot' &&
    'botId' in to &&
    to.botId === botId
  )
}

async function finalizeCommittedHandoverTransfer(args: {
  context: RpcContext
  source: HandoverItemTransferSource
  validated: HandoverCheckpointItem
  target: { chatId: string; sessionId: string; title: string | null }
  eventId: number | null
  unchanged: boolean
}): Promise<OrchestrationHandoverTransferredItem> {
  const { botItems } = args.context.runtime.parts.bots
  const store = botItems.store()
  // Reassignment has committed: post-commit reads or notification failures must never turn a
  // committed ownership transfer into `itemNotTransferred`.
  let updated: BotItemRecord | null = null
  try {
    updated = await store.get(args.validated.uid)
  } catch (error) {
    console.warn('[bots] could not re-read handed-over item after reassign', error)
  }
  if (!args.unchanged) {
    try {
      botItems.numbers.saw(updated?.number ?? args.validated.number)
      botItems.changed([updated ?? { uid: args.validated.uid, ownerBotId: args.source.bot.id }])
    } catch (error) {
      console.warn('[bots] could not publish handed-over item change', error)
    }
    await itemCommentUploads(store, [args.validated.uid])
      .then((uploads) =>
        claimTakenOverItemUploads(botItems, args.target.sessionId, uploads, [args.validated.chatId])
      )
      .catch((error: unknown) =>
        console.warn('[bots] could not claim handed-over item files', error)
      )
  }
  return {
    number: updated?.number ?? args.validated.number,
    uid: updated?.uid ?? args.validated.uid,
    title: updated?.title ?? args.validated.title,
    previousChatId: args.validated.chatId,
    eventId: args.eventId === null ? null : botItemEventId(args.eventId),
    ...(args.unchanged ? { unchanged: true as const } : {})
  }
}

/** Read-only check for an already-committed handover reassignment event under `operationId`.
 *  Never writes to the item store; publishes list notifications when a committed move is found. */
export async function findCommittedHandoverTransferReadOnly(args: {
  context: RpcContext
  source: HandoverItemTransferSource
  validated: HandoverCheckpointItem
  target: { chatId: string; sessionId: string; title: string | null }
  operationId: string
}): Promise<OrchestrationHandoverTransferredItem | null> {
  const store = args.context.runtime.parts.bots.botItems.store()
  let beforeId = 0
  for (let pageIndex = 0; pageIndex < READ_ONLY_REASSIGN_MAX_PAGES; pageIndex += 1) {
    const page = await store.eventsBefore(
      args.validated.uid,
      beforeId,
      READ_ONLY_REASSIGN_PAGE_SIZE
    )
    for (let i = page.length - 1; i >= 0; i -= 1) {
      const event = page[i]
      if (
        event &&
        matchesCommittedHandoverReassign(
          event,
          args.operationId,
          args.source.bot.id,
          args.target.chatId
        )
      ) {
        return finalizeCommittedHandoverTransfer({
          context: args.context,
          source: args.source,
          validated: args.validated,
          target: args.target,
          eventId: event.id,
          unchanged: false
        })
      }
    }
    if (page.length < READ_ONLY_REASSIGN_PAGE_SIZE) {
      return null
    }
    const oldestId = page[0]?.id
    if (oldestId === undefined || (beforeId !== 0 && oldestId >= beforeId)) {
      return null
    }
    beforeId = oldestId
  }
  return null
}

export async function transferHandoverItemAfterDelivery(
  context: RpcContext,
  source: HandoverItemTransferSource,
  validated: HandoverCheckpointItem,
  target: { chatId: string; sessionId: string; title: string | null },
  subject: string,
  operationId: string
): Promise<OrchestrationHandoverTransferredItem> {
  const { botItems } = context.runtime.parts.bots
  const store = botItems.store()
  const targetSource = botItems.chatSource(source.bot, target.chatId, source.rootOf, target.title)
  const note = handoverReassignNote({
    sourceChatId: source.chatId,
    sourceChatTitle: source.chatTitle,
    targetChatId: target.chatId,
    targetChatTitle: target.title,
    subject
  })
  const out = await store.reassign(
    validated.uid,
    {
      kind: 'bot',
      botId: source.bot.id,
      name: source.bot.name,
      chatId: target.chatId,
      source: targetSource
    },
    source.actor,
    {
      note,
      expectedChatId: validated.chatId,
      idempotencyKey: operationId,
      fromBotId: source.bot.id,
      fromBotName: source.bot.name,
      suppressMail: true
    }
  )
  return finalizeCommittedHandoverTransfer({
    context,
    source,
    validated,
    target,
    eventId: out.eventId,
    unchanged: Boolean(out.unchanged)
  })
}
