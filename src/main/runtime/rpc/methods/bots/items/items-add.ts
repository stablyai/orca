// `bots.items.add`: an item in the caller's chat, or (`--for`, `--chat`) for another bot or another of
// its own chats. The second goes as ordinary bot request mail from the calling chat; the item is made
// in the chat the request landed in, right after it is stored and before that chat is woken.
import { createHash, randomUUID } from 'node:crypto'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { BotItemsAddParams } from '#shared/rpc-contract/bots-items-params'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { BOT_ITEM_LIMITS } from '#shared/bots/items/bot-items'
import { botItemHandoffMailId } from '#shared/bots/items/bot-item-note-runs'
import { botItemRequestMail } from '../../../../../bots/items/bot-items-mail-text'
import {
  assertBotItemAddable,
  botItemCommentData,
  linkWords,
  uniqueBotItemLinks,
  type BotItemAddInput,
  type BotItemAddKey,
  type BotItemWriteOutcome,
  type BotItemLinkInput
} from '../../../../../bots/items/bot-items-input'
import {
  failureHeldChat,
  heldChatWaitsUntil
} from '../../../../../bots/chats/bot-held-chat-request'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { SendBotRequestArgs } from '../../orchestration/messaging/bot-request-send-args'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { RpcContext } from '../../../core'
import { decideBotWorkIntro } from '../work-intro'
import { itemsAccess, type BotItemWriter } from './items-caller'
import { readBotTurnStart } from '../../orchestration/messaging/bot-turn-origin'
import type { BotItemSlackOrigin } from '../../../../../bots/items/bot-item-slack-origin'
import { startedWorkIsFor } from '../../../../../bots/turns/bot-read-for'
import { keptAskers } from './close-acts-for'
import { botChatAddress, parseBotChatId } from '../../orchestration/messaging/bot-chat-address'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { sendToBot } from '../../orchestration/messaging/bot-request-send'
import {
  botNamed,
  linkedItemsAdvice,
  itemLinkInBotFolder,
  parseItemLink,
  parseWritableItemLink,
  writeResult,
  writerOf,
  type BotItemWriteResult
} from './write-support'
import { assertBotItemSetInput } from '../../../../../bots/items/bot-items-edits'
import { botItemListScope, botItemPeopleOfChat } from '../../../../../bots/items/bot-item-access'

const adding = new Map<string, Promise<void>>()

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

type PrepareInitialQuestion = (
  writer: BotItemWriter,
  item: { chatId: string; origin: BotItemSlackOrigin | null },
  askedFor: BotItemAddInput['workIsFor']
) => Promise<{
  fields: NonNullable<BotItemAddInput['question']>
  finish: (outcome: BotItemWriteOutcome) => Promise<BotItemWriteResult>
}>

export async function addItem(
  params: BotItemsAddParams,
  context: RpcContext,
  prepareQuestion: PrepareInitialQuestion
): Promise<BotItemWriteResult> {
  const { runtime } = context
  const writer = writerOf(params, context)
  const target = params.forBot
    ? botNamed(params.forBot, writer.bot, runtime.parts.bots.records.list())
    : writer.bot
  const keyHash =
    params.idempotencyKey === undefined ? undefined : digest([target.id, params.idempotencyKey])
  const create = () => addToBot(params, context, writer, target, keyHash, prepareQuestion)
  // A handoff sends mail before the item transaction. Queue only retries of the same create.
  return keyHash ? runKeyedSerializedOperation(adding, keyHash, create) : create()
}

function initialQuestion(params: BotItemsAddParams, own: boolean): boolean {
  const asks = params.status === 'needs_you'
  if (asks !== Boolean(params.ask || params.comment?.trim())) {
    throw new BotItemError(
      'invalid_argument',
      'Use --status needs-you together with --ask or a nonblank --comment.'
    )
  }
  if (asks && !own) {
    throw new BotItemError('not_owner', 'Only the owning bot can ask its owner a question.')
  }
  if (asks) {
    assertBotItemSetInput({ status: 'needs_you', comment: params.comment, ask: params.ask })
    botItemCommentData(params.comment, params.ask)
  }
  return asks
}

function creationKey(
  context: RpcContext,
  params: BotItemsAddParams,
  ownerBotId: string,
  links: BotItemLinkInput[],
  keyHash: string
): BotItemAddKey {
  const chatId = params.chat && parseBotChatId(params.chat)
  return {
    keyHash,
    // Only caller inputs are stable across retries. The current turn's origin can change.
    requestHash: digest([
      params.title,
      params.description,
      params.doneMeans,
      params.status ?? 'planned',
      uniqueBotItemLinks(links).map(linkWords).sort(),
      ownerBotId,
      chatId ? formatOrcaSessionAddress(chatId) : params.chat,
      params.ask ?? params.comment
    ]),
    ...botItemListScope(itemsAccess(context))
  }
}

const itemSendKey = (identity: BotItemAddKey): string => `item-add:${identity.keyHash}`

/** Mail landed but the item transaction never finished. Only its sender can finish the handoff. */
async function acceptedHandoff(
  context: RpcContext,
  writer: BotItemWriter,
  ownerBotId: string,
  identity: BotItemAddKey
) {
  const prior = await orchestrationReader().read(
    context.runtime.parts.orchestration.getOrchestrationDb(),
    'botItemHandoff',
    { ownerBotId, sendKey: itemSendKey(identity) }
  )
  if (!prior) {
    return undefined
  }
  if (
    prior.fromBotId !== writer.bot.id ||
    prior.from !== sessionCallerOf(context.orchestrationCaller)?.address
  ) {
    throw new BotItemError('not_owner', 'This chat cannot reuse that creation key.')
  }
  if (prior.requestHash !== identity.requestHash) {
    throw new BotItemError(
      'idempotency_key_conflict',
      'That key belongs to a different item request.'
    )
  }
  return { uid: prior.uid, landed: landedChat(prior.to) }
}

async function addToBot(
  params: BotItemsAddParams,
  context: RpcContext,
  writer: BotItemWriter,
  target: BotItemWriter['bot'],
  keyHash: string | undefined,
  prepareQuestion: PrepareInitialQuestion
): Promise<BotItemWriteResult> {
  const { runtime } = context
  const store = runtime.parts.bots.botItems.store()
  const asks = initialQuestion(params, writer.bot.id === target.id)
  const typed = await Promise.all(
    (params.links ?? []).map((ref) =>
      itemLinkInBotFolder(parseWritableItemLink(ref, '<n>'), target)
    )
  )
  const idempotency = keyHash ? creationKey(context, params, target.id, typed, keyHash) : undefined
  if (idempotency) {
    const replay = await store.replayAdd(target.id, idempotency, writer.actor)
    if (replay) {
      return writeResult(context, replay, writer)
    }
  }
  // A retained item can outlive the chat that accepted the request.
  const chat = params.chat
    ? await botChatAddress(runtime, `bot:${target.name}`, params.chat)
    : undefined
  const admitted = idempotency && (await acceptedHandoff(context, writer, target.id, idempotency))
  const closed = await linkedItemsAdvice(store, typed)
  // Before the first item is there, which would read as earlier use.
  await decideBotWorkIntro(runtime, runtime.parts.bots.records.list())
  const { startedIn, actsFor, slackOrigin } = await turnStart(context, writer)
  const workIsFor = await startedWorkIsFor(runtime, writer.sessionId)
  const links = uniqueBotItemLinks(startedIn ? withOrigin(typed, startedIn) : typed)
  const here = target.id === writer.bot.id && chat === undefined
  const question = asks
    ? await prepareQuestion(
        writer,
        {
          chatId: chat ?? writer.actor.chatId,
          origin: here ? slackOrigin : null
        },
        workIsFor
      )
    : null
  const fields = {
    ...(idempotency ? { idempotency } : {}),
    ...(question ? { question: question.fields } : {}),
    title: params.title,
    ...(params.description !== undefined ? { description: params.description } : {}),
    ...(params.doneMeans !== undefined ? { doneMeans: params.doneMeans } : {}),
    status: params.status === 'working' ? 'working' : 'planned',
    links,
    ...(startedIn ? { startedIn } : {}),
    ...(actsFor ? { actsFor } : {}),
    ...(workIsFor ? { workIsFor } : {})
  } satisfies Partial<BotItemAddInput>
  const finish =
    question?.finish ?? ((outcome: BotItemWriteOutcome) => writeResult(context, outcome, writer))
  if (here) {
    const outcome = await store.add(
      {
        ...fields,
        ...(slackOrigin ? { slackOrigin } : {}),
        ownerBotId: writer.bot.id,
        chatId: writer.actor.chatId,
        source: writer.source,
        actsForAccounts: writer.actsForAccounts
      },
      writer.actor
    )
    return finish({ ...outcome, ...closed })
  }
  assertBotItemAddable(fields)
  const uid = admitted?.uid ?? randomUUID()
  const messageId = botItemHandoffMailId(uid)
  const sent =
    admitted ??
    (await sendItemRequest(context, {
      type: 'handoff',
      to: chat ?? `bot:${target.name}`,
      messageId,
      itemCreation: idempotency
        ? {
            ownerBotId: target.id,
            sendKey: itemSendKey(idempotency),
            requestHash: idempotency.requestHash,
            uid
          }
        : undefined,
      ...botItemRequestMail({
        uid,
        title: params.title,
        doneMeans: params.doneMeans ?? null,
        keyed: !!idempotency
      })
    }))
  try {
    const home = sent.landed === target.chatSessionId
    const held = home ? await failureHeldChat(runtime, sent.landed, home) : null
    const chatId = runtime.parts.bots.botItems.chatRootOf(sent.landed)
    const title = runtime.parts.bots.botItems.chatTitleOf(chatId)
    const actsForAccounts = botItemPeopleOfChat(runtime, chatId)
    const outcome = await store.add(
      {
        ...fields,
        uid,
        ownerBotId: target.id,
        chatId,
        source: runtime.parts.bots.botItems.chatSource(
          target,
          chatId,
          (id) => runtime.parts.bots.botItems.chatRootOf(id),
          title
        ),
        madeBy: { botId: writer.bot.id, chatId: writer.actor.chatId },
        actsForAccounts
      },
      writer.actor
    )
    const result = await finish({ ...outcome, ...closed })
    const waits = heldChatWaitsUntil(target.name, held)
    return waits ? { ...result, waits } : result
  } finally {
    if ('nudge' in sent) {
      sent.nudge()
    }
  }
}

/** The thread, issue or pull request the calling turn's work started in, so its result goes back
 *  there, and whom the turn acts for when that is firm, so a close keeps whom the item was added
 *  for; neither when the turn can't be read, which never stops the add. */
async function turnStart(
  context: RpcContext,
  writer: Pick<BotItemWriter, 'sessionId' | 'actor' | 'bot'>
): Promise<{
  startedIn: string | null
  actsFor: BotRequestAsker[] | null
  slackOrigin: BotItemSlackOrigin | null
}> {
  try {
    const { place, actsFor, slackOrigin } = await readBotTurnStart(
      context.runtime,
      context.runtime.parts.orchestration.getOrchestrationDb(),
      writer.sessionId,
      writer.actor.chatId,
      writer.bot.id
    )
    return {
      startedIn: place?.url ?? null,
      actsFor: actsFor && keptAskers(actsFor),
      slackOrigin
    }
  } catch (error) {
    // A newest turn only the whole conversation's sends could place: neither, as designed.
    if (!(error instanceof Error && error.name === 'JournalWindowNotIndexed')) {
      console.warn('[bots] could not read where an item started', error)
    }
    return { startedIn: null, actsFor: null, slackOrigin: null }
  }
}

/** The typed links plus the origin's, unless one names the same page (a Slack link may add
 *  `?thread_ts=`). */
function withOrigin(typed: BotItemLinkInput[], url: string): BotItemLinkInput[] {
  const origin = parseItemLink(url)
  const key = (link: BotItemLinkInput) =>
    `${link.kind}:${link.kind === 'url' ? link.ref.split(/[?#]/)[0] : link.ref}`
  // An add already at the link limit keeps its own links: the origin is guidance, never a refusal.
  const full = typed.length >= BOT_ITEM_LIMITS.links
  return full || typed.some((link) => key(link) === key(origin)) ? typed : [...typed, origin]
}

/** Sends as the verified calling chat, through the path `orchestration send --to bot:` takes, so the
 *  mail carries whom the turn acts for and its chain; resolves the session the request landed in. Its
 *  recipient wakes on `nudge`. */
export async function sendItemRequest(
  context: RpcContext,
  mail: {
    type: 'handoff' | 'status'
    to: string
    messageId: string
    subject: string
    body: string
    chatPicked?: boolean
    itemCreation?: SendBotRequestArgs['itemCreation']
  }
): Promise<{ landed: string; nudge: () => void }> {
  const { runtime } = context
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const caller = sessionCallerOf(context.orchestrationCaller)
  if (!caller) {
    throw new BotItemError('invalid_argument', "Run this from the bot's chat.")
  }
  const sent = await sendToBot(
    { runtime, orchestrationCaller: caller, recordMutationReceipt: undefined },
    {
      params: { subject: mail.subject, body: mail.body, type: mail.type },
      from: caller.address,
      to: mail.to,
      sender: caller,
      routing: { run: undefined },
      messageId: mail.messageId,
      holdNudge: true,
      itemCreation: mail.itemCreation,
      chatPicked: mail.chatPicked
    }
  )
  const message = sent ? db.inbox.getMessageById(mail.messageId) : undefined
  if (!sent) {
    throw new BotItemError('invalid_argument', `${mail.to} reaches no bot on this computer.`)
  }
  if (!message) {
    // A blocked admission answers with another send's receipt and stores nothing of this one.
    throw new BotItemError(
      'invalid_argument',
      'That bot already has this request, so nothing was written.'
    )
  }
  return { landed: landedChat(message.to_handle), nudge: sent.nudge }
}

function landedChat(address: string): string {
  const prefix = 'orca_session_id:'
  return address.startsWith(prefix) ? address.slice(prefix.length) : address
}
