// `bots.items.*` writes: only from a bot's own chat on this host, authored by that bot.
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import {
  BotItemsAdd,
  BotItemsCancel,
  BotItemsComment,
  BotItemsDone,
  BotItemsLink,
  BotItemsSet
} from '../../../../../../shared/rpc-contract/bots-items-params'

import { botItemAskAdvice } from '../../../../../../shared/bots/items/bot-item-ask-advice'
import {
  dispatchStarterBotId,
  linksOutsideLinkedChains
} from '../../../../../bots/items/bot-item-dispatch-facts'
import { defineMethod, type RpcContext } from '../../../core'
import { addItem } from './items-add'
import { admitBotItemFiles } from './bot-files'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { closeFinishedBotChat } from '../../../../../bots/chats/bot-finished-chat-close'
import {
  assertBotItemSetInput,
  assertBotItemVersion
} from '../../../../../bots/items/bot-items-edits'
import {
  assertBotItemAttach,
  assertBotItemOwnerWrite
} from '../../../../../bots/items/bot-items-tables'
import {
  assertBotItemLinkRoom,
  uniqueBotItemLinks,
  type BotItemLinkInput
} from '../../../../../bots/items/bot-items-input'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { Bot } from '../../../../../../shared/bot-types'
import type { Automation } from '../../../../../../shared/automations/automation-definition'
import {
  itemWaitFacts,
  type ItemWaitFacts
} from '../../../../../../shared/automations/item-wait-events'
import { commentAsMaker, requireMakerCommentChat } from './maker-comment'
import {
  currentChat,
  runtimeChatHost
} from '../../../../../external-conversations/external-conversation-chat'
import { pendingAsyncQuestionPrompt } from '../../../../../external-conversations/external-conversation-async-questions'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import { localItemCards } from '../../../../../bots/items/bot-item-local-cards'
import type { BotItemSlackOrigin } from '../../../../../bots/items/bot-item-slack-origin'
import { closingChatActsFor } from './close-acts-for'
import { checkBotItemCloseGuard } from './close-guard'
import { shouldSuppressSlackOriginAsk } from '../../orchestration/messaging/bot-turn-origin'
import {
  lostItemOf,
  parseWritableItemLink,
  resolveItem,
  writeResult,
  writerOf
} from './write-support'

const ADD = defineMethod({
  name: 'bots.items.add',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotItemsAdd,
  handler: addItem
})

const SET = defineMethod({
  name: 'bots.items.set',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotItemsSet,
  handler: async (params, context) => {
    const writer = writerOf(params, context)
    const store = context.runtime.botItems.store()
    const item = await resolveItem(store, params.item, () => lostItemOf(context, writer.bot))
    const { expectedVersion, title, description, doneMeans, status, note, reason, force } = params
    let { comment, ask } = params
    if (params.files?.length && !comment?.trim() && !ask) {
      throw new BotItemError('invalid_argument', '--file goes with --comment. Nothing was posted.')
    }
    const closing = status === 'done' || status === 'canceled'
    if (params.files?.length || expectedVersion !== undefined || closing) {
      // Refuse stale/invalid writes before admitting files or calling GitHub. The transaction checks again.
      assertBotItemSetInput({ ...params, comment, ask })
      assertBotItemOwnerWrite(item, writer.actor, status)
      assertBotItemVersion(item, expectedVersion)
    }
    const closeGuard = closing
      ? await checkBotItemCloseGuard({ context, writer, item, to: status, note, reason, force })
      : {}
    // With an ask, the files go under its own context; its comment is the host's rendering of it.
    const words = ask ? (ask.context ?? '') : (comment ?? '')
    const attached = await admitBotItemFiles(context, item, words, params.files)
    if (ask && params.files?.length) {
      ask = { ...ask, ...(attached.text ? { context: attached.text } : {}) }
    } else if (!ask && comment !== undefined) {
      comment = attached.text
    }
    const images = attached.images.length > 0 ? attached.images : undefined
    // Asked by the item's own thread chat while its thread's turn ran, the owner's answer, mailed to
    // that chat, goes back to that thread. Home Chat, which the bot's direct messages share with its
    // owner in Orca, keeps it in Orca, as does an ask about another chat's item.
    const asked =
      ask &&
      writer.source.kind === 'thread' &&
      writer.actor.chatId === item.chatId &&
      context.runtime
        .getExternalConversationSeam()
        ?.conversationTurn(runtimeChatHost(context.runtime), writer.sessionId)
        ? { askedInConversation: writer.sessionId }
        : {}
    // The chat's open async question rides this ask, so the owner's answer here settles it there.
    const chat = ask
      ? getStructuredAgentSessionHost()?.readStatusSummary(writer.sessionId)
      : undefined
    const awaited = chat?.awaitsAnswer && chat.awaitsQuestion?.itemId
    const chatQuestion = awaited
      ? { chatQuestion: { sessionId: writer.sessionId, itemId: awaited } }
      : {}
    const question =
      status === 'needs_you' && (ask !== undefined || Boolean(comment?.trim()))
        ? await questionInItsChat(context, writer, item)
        : null
    const changes = {
      ...(closing ? { closedFor: await closingChatActsFor(context, writer, item.uid) } : {}),
      expectedVersion,
      title,
      description,
      doneMeans,
      status,
      note,
      reason,
      force,
      ...closeGuard,
      comment,
      ask,
      images,
      ...asked,
      ...chatQuestion,
      suppressSlackOriginCard: question && question.state !== 'ask' ? true : undefined
    }
    const defined = Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined)
    )
    const outcome = await store.set(item.uid, defined, writer.actor)
    const slackQuestion = question && (await questionNotice(context, item.uid, question))
    const written = await writeResult(context, outcome, writer)
    const result =
      slackQuestion && written.eventId !== null ? { ...written, slackQuestion } : written
    if (closing && !outcome.unchanged) {
      void closeFinishedBotChat(context.runtime, item.ownerBotId, item.chatId, 'task').catch(
        (error: unknown) => console.warn('[bots] could not close finished task chat', error)
      )
    }
    // A tip back to the bot when its ask may be hard to read; the ask is already posted as written.
    const wrote = outcome.asked || Boolean(comment?.trim()) || ask !== undefined
    const { needsYouTip: tip } = botWorkChoiceTexts(
      context.runtime.bots.workChoices(writer.bot)
    ).questions
    // `slackQuestion` already says who asks; the chat tip next to it would contradict it.
    const told = tip && result.slackQuestion
    const advice =
      status === 'needs_you' && result.eventId !== null && !result.advice && wrote && !told
        ? tip
          ? { codes: [], tip }
          : botItemAskAdvice({ comment, ask })
        : null
    return advice ? { ...result, advice } : result
  }
})

const COMMENT = defineMethod({
  name: 'bots.items.comment',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotItemsComment,
  handler: async (params, context) => {
    const writer = writerOf(params, context)
    const store = context.runtime.botItems.store()
    const item = await resolveItem(store, params.item, () => lostItemOf(context, writer.bot))
    const isMaker = item.ownerBotId !== writer.bot.id && item.madeBy?.botId === writer.bot.id
    if (params.files?.length && !isMaker && item.ownerBotId !== writer.bot.id) {
      assertBotItemOwnerWrite(item, writer.actor)
    }
    // Validate a `--for` maker's destination before admitting files so a closed chat claims nothing.
    const makerChat = isMaker ? await requireMakerCommentChat(context.runtime, item) : undefined
    const { text, images } = await admitBotItemFiles(
      context,
      item,
      params.text,
      params.files,
      makerChat
    )
    const outcome = isMaker
      ? await commentAsMaker(context, writer, item, text, images, makerChat)
      : await store.comment(item.uid, text, writer.actor, images)
    return writeResult(context, outcome, writer)
  }
})

async function closeBotItem(
  context: RpcContext,
  params: {
    item: string
    bot?: string
    callerSessionId?: string
    note?: string
    reason?: string
    force?: boolean
  },
  to: 'done' | 'canceled'
) {
  const writer = writerOf(params, context)
  const store = context.runtime.botItems.store()
  const item = await resolveItem(store, params.item, () => lostItemOf(context, writer.bot))
  const { note, reason, force } = params
  const guard = await checkBotItemCloseGuard({ context, writer, item, to, note, reason, force })
  const actsFor = await closingChatActsFor(context, writer, item.uid)
  const options = {
    ...(force ? { force: true } : {}),
    ...(to === 'done' && reason !== undefined ? { reason } : {}),
    ...guard
  }
  const outcome = await store.close(
    item.uid,
    to,
    to === 'done' ? note : reason,
    writer.actor,
    actsFor,
    Date.now(),
    options
  )
  const result = await writeResult(context, outcome, writer)
  if (!outcome.unchanged) {
    void closeFinishedBotChat(context.runtime, item.ownerBotId, item.chatId, 'task').catch(
      (error: unknown) => console.warn('[bots] could not close finished task chat', error)
    )
  }
  return result
}

const DONE = defineMethod({
  name: 'bots.items.done',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotItemsDone,
  handler: (params, context) => closeBotItem(context, params, 'done')
})

const CANCEL = defineMethod({
  name: 'bots.items.cancel',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotItemsCancel,
  handler: (params, context) => closeBotItem(context, params, 'canceled')
})

const LINK = defineMethod({
  name: 'bots.items.link',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotItemsLink,
  handler: async (params, context) => {
    const writer = writerOf(params, context)
    const store = context.runtime.botItems.store()
    const item = await resolveItem(store, params.item, () => lostItemOf(context, writer.bot))
    const db = context.runtime.getOrchestrationDb()
    const requested = params.refs.map((ref) => parseWritableItemLink(ref, item.number))
    const startedBy: Record<string, string | null> =
      item.ownerBotId === writer.bot.id
        ? {}
        : startersOf(db, requested, context.runtime.bots.list())
    // Every worker named is checked, one already linked too, so a mixed call fails whole.
    assertBotItemAttach(item, writer.actor, requested, (id) => startedBy[id] ?? null)
    // A step of a follow-up chain the item already links is that worker again: no second link.
    const held = await store.links(item.uid)
    const links = linksOutsideLinkedChains(db, held, requested)
    if (params.check) {
      // The write's own bound, so nothing is created that can't link.
      assertBotItemLinkRoom(held.length, uniqueBotItemLinks(links, held).length)
      return null
    }
    const outcome = await store.link(
      item.uid,
      links,
      writer.actor,
      startedBy,
      Date.now(),
      linkedAutomationFacts(context.runtime, links)
    )
    return writeResult(context, outcome, writer)
  }
})

/** Each linked automation's name and triggers, kept on the item for when it is gone. */
function linkedAutomationFacts(
  runtime: { showAutomation: (id: string) => Pick<Automation, 'id' | 'name' | 'on'> },
  links: readonly BotItemLinkInput[]
): ItemWaitFacts[] {
  return links.flatMap((link) => {
    if (link.kind !== 'automation') {
      return []
    }
    try {
      return [itemWaitFacts(runtime.showAutomation(link.ref))]
    } catch {
      // Already gone: the link keeps only its id, as before.
      return []
    }
  })
}

/** Who started each worker named, read only for a link to someone else's item. */
function startersOf(
  db: OrchestrationDb,
  links: readonly BotItemLinkInput[],
  bots: readonly Bot[]
): Record<string, string | null> {
  return Object.fromEntries(
    links.flatMap((link) =>
      link.kind === 'dispatch' ? [[link.ref, dispatchStarterBotId(db, link.ref, bots)]] : []
    )
  )
}

/** What `item set` tells an assistant whose question belongs in the Slack thread it works in. */
const SLACK_QUESTION_WORDS = {
  card: "Orca posts this question in the Slack thread as a card, after your reply. Don't repeat it there.",
  ask: 'Orca posts no card for this question: ask it in your reply there, in plain words, with its options. Slack shows file names without their folders, so tell such options apart in words.',
  already_there:
    'Your open question is already in the Slack thread, so Orca posts no card. If this one asks something else, ask it in your reply there, in plain words.'
} as const

type ChatQuestion = {
  origin: BotItemSlackOrigin
  state: 'ask' | 'already_there' | 'elsewhere'
}

/** Before a card is looked for: a question that isn't this item's chat's (null), was asked in a turn from
 *  elsewhere, already stands there, or is the assistant's to ask unless its card comes. */
async function questionInItsChat(
  { runtime }: RpcContext,
  { actor, sessionId }: ReturnType<typeof writerOf>,
  item: Awaited<ReturnType<typeof resolveItem>>
): Promise<ChatQuestion | null> {
  const origin = await runtime.botItems.store().itemSlackOrigin(item.uid)
  if (!origin || actor.chatId !== item.chatId) {
    return null
  }
  const db = runtime.getOrchestrationDb()
  if (await shouldSuppressSlackOriginAsk(runtime, db, sessionId, actor.chatId, origin)) {
    return { origin, state: 'elsewhere' }
  }
  const standing = pendingAsyncQuestionPrompt(currentChat(runtimeChatHost(runtime)), sessionId)
  return { origin, state: standing ? 'already_there' : 'ask' }
}

/** Once the question is written: whether its card comes, in words for the chat's app. */
async function questionNotice(
  { runtime }: RpcContext,
  uid: string,
  { origin, state }: ChatQuestion
): Promise<string | null> {
  if (state === 'elsewhere') {
    return null
  }
  const { source, accountId } = origin
  const cards =
    source === 'slack' ? runtime.botItems.slackDrain : localItemCards()?.drainOf(accountId)
  const comes = state === 'ask' && (await cards?.cardComes(uid))
  const words = SLACK_QUESTION_WORDS[comes ? 'card' : state]
  const name = CONNECTOR_SOURCE_NAMES[source]
  return source === 'slack'
    ? words
    : words.replace('the Slack thread', `the ${name} chat`).replace('Slack', name)
}

export const BOT_ITEMS_WRITE_METHODS = [ADD, SET, COMMENT, DONE, CANCEL, LINK]
