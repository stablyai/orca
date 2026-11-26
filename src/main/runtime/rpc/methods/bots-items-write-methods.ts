// `bots.items.*` writes: only from a bot's own chat on this host, authored by that bot.
import {
  BotItemsAdd,
  BotItemsCancel,
  BotItemsComment,
  BotItemsDone,
  BotItemsLink,
  BotItemsSet
} from '../../../../shared/rpc-contract/bots-items-params'

import { botItemAskAdvice } from '../../../../shared/bots/bot-item-ask-advice'
import {
  dispatchStarterBotId,
  linksOutsideLinkedChains
} from '../../../bots/bot-item-dispatch-facts'
import { defineMethod, type RpcContext } from '../core'
import { addItem } from './bots-items-add'
import { admitBotItemFiles } from './bots-items-bot-files'
import { BotItemError } from '../../../bots/bot-item-error'
import { closeFinishedBotChat } from '../../../bots/bot-finished-chat-close'
import { botItemAskWhileWorker } from '../../../bots/bot-item-ask-while-worker'
import {
  parseBotItemAskWhile,
  type BotItemAskWhile
} from '../../../../shared/bots/bot-item-ask-while'
import { assertBotItemSetInput, assertBotItemVersion } from '../../../bots/bot-items-edits'
import { assertBotItemAttach, assertBotItemOwnerWrite } from '../../../bots/bot-items-tables'
import {
  assertBotItemLinkRoom,
  linkWords,
  type BotItemLinkInput
} from '../../../bots/bot-items-input'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { Bot } from '../../../../shared/bot-types'
import type { Automation } from '../../../../shared/automations/automation-definition'
import { itemWaitFacts, type ItemWaitFacts } from '../../../../shared/automations/item-wait-events'
import { commentAsMaker, requireMakerCommentChat } from './bots-items-maker-comment'
import { runtimeChatHost } from '../../../external-conversations/external-conversation-chat'
import { closingChatActsFor } from './bots-items-close-acts-for'
import { checkBotItemCloseGuard } from './bots-items-close-guard'
import {
  parseWritableItemLink,
  resolveItem,
  writeResult,
  writerOf
} from './bots-items-write-support'

const ADD = defineMethod({
  name: 'bots.items.add',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsAdd,
  handler: addItem
})

const SET = defineMethod({
  name: 'bots.items.set',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsSet,
  handler: async (params, context) => {
    const writer = writerOf(params, context)
    const store = context.runtime.botItems.store()
    const item = await resolveItem(store, params.item)
    const { expectedVersion, title, description, doneMeans, status, note, reason, force } = params
    let { comment, ask } = params
    if (params.files?.length && !comment?.trim() && !ask) {
      throw new BotItemError('invalid_argument', '--file goes with --comment. Nothing was posted.')
    }
    const closing = status === 'done' || status === 'canceled'
    const db = context.runtime.getOrchestrationDb()
    const askWhile = params.while === undefined ? undefined : hostAskWhile(params.while, db)
    if (params.files?.length || expectedVersion !== undefined || closing || askWhile) {
      // Refuse stale or invalid writes before admitting files or calling GitHub. The transaction checks again.
      assertBotItemSetInput({ ...params, comment, ask, askWhile })
      assertBotItemOwnerWrite(item, writer.actor, status)
      assertBotItemVersion(item, expectedVersion)
    }
    const closeGuard = closing
      ? await checkBotItemCloseGuard({ context, writer, item, to: status, note, reason, force })
      : {}
    const askWhileLinks =
      askWhile?.kind === 'dispatch'
        ? linksOutsideLinkedChains(db, await store.links(item.uid), [
            { kind: 'dispatch', ref: askWhile.ref }
          ])
        : undefined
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
      askWhile,
      askWhileLinks,
      ...asked
    }
    const defined = Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined)
    )
    const outcome = await store.set(item.uid, defined, writer.actor)
    const result = await writeResult(context, outcome, writer)
    if (closing && !outcome.unchanged) {
      void closeFinishedBotChat(context.runtime, item.ownerBotId, item.chatId, 'task').catch(
        (error: unknown) => console.warn('[bots] could not close finished task chat', error)
      )
    }
    // A tip back to the bot when its ask may be hard to read; the ask is already posted as written.
    const advice =
      status === 'needs_you' && result.eventId !== null ? botItemAskAdvice({ comment, ask }) : null
    // Echoed so the CLI confirms what this host keeps, never only what it sent.
    const kept = askWhile && result.eventId !== null ? { askWhile } : {}
    return advice ? { ...result, ...kept, advice } : { ...result, ...kept }
  }
})

/** `--while` as this host can keep it: a worker that runs now, or a time to come. */
function hostAskWhile(value: string, db: OrchestrationDb): BotItemAskWhile {
  const parsed = parseBotItemAskWhile(value, Date.now())
  if (!parsed.ok) {
    throw new BotItemError('invalid_argument', `${parsed.message} Nothing was posted.`)
  }
  if (parsed.value.kind === 'dispatch') {
    const state = botItemAskWhileWorker(db, parsed.value.ref)
    if (state === 'unknown') {
      throw new BotItemError(
        'invalid_argument',
        `No worker dispatch:${parsed.value.ref} on this computer, so Orca couldn't withdraw the ask when it ends. Nothing was posted.`
      )
    }
    if (state !== 'running') {
      throw new BotItemError(
        'invalid_argument',
        `Worker dispatch:${parsed.value.ref} already ended; ask without --while, or name a running worker. Nothing was posted.`
      )
    }
  }
  return parsed.value
}

const COMMENT = defineMethod({
  name: 'bots.items.comment',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsComment,
  handler: async (params, context) => {
    const writer = writerOf(params, context)
    const store = context.runtime.botItems.store()
    const item = await resolveItem(store, params.item)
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
  const item = await resolveItem(store, params.item)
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
  params: BotItemsDone,
  handler: (params, context) => closeBotItem(context, params, 'done')
})

const CANCEL = defineMethod({
  name: 'bots.items.cancel',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsCancel,
  handler: (params, context) => closeBotItem(context, params, 'canceled')
})

const LINK = defineMethod({
  name: 'bots.items.link',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsLink,
  handler: async (params, context) => {
    const writer = writerOf(params, context)
    const store = context.runtime.botItems.store()
    const item = await resolveItem(store, params.item)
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
      const fresh = links.filter((l) => !held.some((h) => h.kind === l.kind && h.ref === l.ref))
      assertBotItemLinkRoom(held.length, new Set(fresh.map(linkWords)).size)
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

export const BOT_ITEMS_WRITE_METHODS = [ADD, SET, COMMENT, DONE, CANCEL, LINK]
