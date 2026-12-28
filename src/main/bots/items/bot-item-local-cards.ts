// An item's question cards in the chat apps this computer connects to itself (Telegram, Feishu / Lark).
// Slack's queue decides, orders and retries them; this posts and edits the message, and takes its taps.
import { randomUUID } from 'node:crypto'
import * as z from 'zod'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '#shared/connector-cloud-features'
import type {
  ConnectorItemAskContent,
  ConnectorItemAskSyncRequest,
  ConnectorItemAskSyncResponse
} from '#shared/connector-item-ask-contract'
import { redactPostStrings } from '#shared/connectors/connector-post-redaction'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  SIGNED_OUT,
  UNREADABLE_ANSWER,
  type ConnectorResult
} from '../../connector-cloud/connector-cloud-request'
import {
  fitOptionMeanings,
  optionMeanings
} from '../../external-conversations/external-conversation-option-meanings'
import type { BotItemAnswerDeps, recordBotItemCardAnswer } from './bot-item-answer-admission'
import type { BotItemSlackDrain, BotItemSlackDrainDeps } from './bot-item-slack-drain'
import { botWantsNoCards } from './bot-item-slack-drain-confirm'
import type { BotItemCardSource, BotItemSlackIntentRecord } from './bot-item-slack-origin'

// Longer labels can be cut on a phone's button, so the card also lists them.
const BUTTON_CLIP_CHARS = 30
const GOES_ON = new Set<unknown>(['working', 'waiting', 'done'])
/** Marks an answer's request as a tap on a card. */
const TAP_ID = 'item-card:'
const CARDS = new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE])

const ShownSchema = lazyZodSchema(() =>
  z.object({
    title: z.string(),
    body: z.string(),
    options: z.array(z.object({ label: z.string(), recommended: z.boolean() }))
  })
)
/** The message a card is, its question and its words: closing it repeats these, not a later private title. */
const SavedSchema = lazyZodSchema(() => ShownSchema.extend({ ref: z.string(), ask: z.number() }))
type Saved = z.infer<typeof SavedSchema>

export type BotItemChatCard = z.infer<typeof ShownSchema> & {
  /** Names the item and its question in a button, within Telegram's 64 bytes. */
  key: string
  closed?: {
    how: 'answeredHere' | 'answeredInOrca' | 'answered' | 'answerInOrca' | 'noLongerWaiting'
    label?: string
  }
}

export type BotItemCardTap = {
  key: string
  index: number
  /** The tapped message: a forwarded or older copy answers nothing. */
  ref: string
  account: string
  botId: string
  userId: string
  name?: string | null
  role: 'owner' | 'member'
}

export type LocalItemCardsDeps = {
  /** Slack's queue, sending to a local app instead. */
  queue: (local: Partial<BotItemSlackDrainDeps>) => BotItemSlackDrain
  existingStore: BotItemSlackDrainDeps['existingStore']
  /** Posts the card, or edits the message `ref`; its message. Null while the app is not connected. */
  put: (
    intent: BotItemSlackIntentRecord,
    card: BotItemChatCard,
    ref?: string
  ) => Promise<string | null>
  answerDeps: () => BotItemAnswerDeps
  /** Passed in: importing it here would make a cycle. */
  record: typeof recordBotItemCardAnswer
}

const cardKey = (uid: string, ask: number): string => `${uid}~${ask}`

export function parseBotItemCardKey(key: string | undefined): { uid: string; ask: number } | null {
  const [, uid, ask] = /^([0-9a-f-]{36})~([1-9]\d{0,15})$/.exec(key ?? '') ?? []
  return uid && ask ? { uid, ask: Number(ask) } : null
}

const savedCard = ({ card }: BotItemSlackIntentRecord): Saved | null =>
  card ? (SavedSchema.safeParse(JSON.parse(card)).data ?? null) : null

function wordsOf(title: string, content: ConnectorItemAskContent): z.infer<typeof ShownSchema> {
  if (content.mode === 'prose') {
    return { title, body: content.text, options: [] }
  }
  const { questions } = content
  const [only] = questions.length === 1 && !questions[0]!.multi ? questions : []
  const options = (only?.options ?? []).map(({ label }, index) => ({
    label,
    recommended: only?.recommended === index
  }))
  const listed =
    options.length === 0 || options.some(({ label }) => label.length > BUTTON_CLIP_CHARS)
  // Buttons that would read alike once cut say their number first, as the list does.
  const alike = new Set(options.map(({ label }) => label.slice(0, BUTTON_CLIP_CHARS)))
  const numbered = alike.size < options.length
  const body = fitOptionMeanings((room) =>
    questions
      .map(({ prompt, options: choices }) => {
        const meanings = optionMeanings(
          choices.map(({ label, detail }) => ({ label, description: detail })),
          room,
          numbered
        )
        const names = listed ? choices.map(({ label }) => `• ${label}`) : []
        return [prompt, ...(meanings.length > 0 ? meanings : names)].join('\n')
      })
      .join('\n\n')
  )
  return {
    title,
    body,
    options: numbered ? options.map((o, i) => ({ ...o, label: `${i + 1}. ${o.label}` })) : options
  }
}

function closedCard(
  { ask, options }: Saved,
  { reason, answer }: Extract<ConnectorItemAskSyncRequest, { state: 'terminal' }>,
  { wentOn, tapped }: { wentOn: boolean; tapped: boolean }
): NonNullable<BotItemChatCard['closed']> {
  if (reason !== 'answered') {
    const open = reason === 'continue_in_orca' ? 'answerInOrca' : 'noLongerWaiting'
    return { how: wentOn ? 'answered' : open }
  }
  if (answer && answer.askEventId !== ask) {
    return { how: 'noLongerWaiting' }
  }
  const [picks] = answer?.picks.length === 1 ? answer.picks : []
  const label = picks?.length === 1 ? options[picks[0]!]?.label : undefined
  return { how: tapped ? 'answeredHere' : 'answeredInOrca', ...(label ? { label } : {}) }
}

export class LocalItemCards {
  /** One queue per connected account, named as its outbox account: `telegram:<bot>`, `lark:<app>`. */
  private readonly drains = new Map<string, BotItemSlackDrain>()

  constructor(private readonly deps: LocalItemCardsDeps) {}

  drainOf(account: string): BotItemSlackDrain {
    let drain = this.drains.get(account)
    if (!drain) {
      const source: BotItemCardSource = account.startsWith('lark:') ? 'lark' : 'telegram'
      drain = this.deps.queue({
        accountId: () => account,
        knownAccountId: () => account,
        cloudFeatures: () => CARDS,
        sync: (request, _signal, intent) =>
          this.show(request, intent).catch((error: unknown) => {
            console.warn('[bots] item card not sent', error)
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both apps' errors have these; any other reads as neither.
            const { lasting, retryAfterSec } = error as {
              lasting?: boolean
              retryAfterSec?: number | null
            }
            return {
              ...UNREADABLE_ANSWER,
              status: lasting ? 400 : null,
              retryAfterMs: retryAfterSec ? retryAfterSec * 1000 : null
            }
          }),
        local: { source, name: CONNECTOR_SOURCE_NAMES[source], mask: redactPostStrings }
      })
      this.drains.set(account, drain)
    }
    return drain
  }

  /** The app reached its servers, first or again: what waited goes out now. */
  connected(account: string): void {
    const drain = this.drainOf(account)
    drain.onHello()
    void drain.startRecovery()
  }

  disconnected(account: string): void {
    this.drains.get(account)?.dispose()
    this.drains.delete(account)
  }

  /** A reply went out: the card behind it may follow. */
  replySent(account: string, externalId: string): void {
    this.drains.get(account)?.onConversationSettled(externalId)
  }

  each(run: (drain: BotItemSlackDrain) => void): void {
    this.drains.forEach(run)
  }

  private async show(
    request: ConnectorItemAskSyncRequest,
    intent: BotItemSlackIntentRecord
  ): Promise<ConnectorResult<ConnectorItemAskSyncResponse>> {
    const { cycle, revision, itemUid } = intent
    const saved = savedCard(intent)
    if (request.state === 'terminal') {
      if (saved) {
        const store = await this.deps.existingStore()
        const events = (await store?.eventsBefore(itemUid, intent.desiredEvent + 1, 3)) ?? []
        const last = events.at(-1)
        const comment = events.findLast(({ kind }) => kind === 'commented')
        const tapped = String(comment?.data.requestId ?? '').startsWith(TAP_ID)
        // Typed in the chat, an answer shows only by the assistant going back to work.
        const wentOn =
          last?.kind === 'status' && last.actor.kind === 'bot' && GOES_ON.has(last.data.to)
        const card = {
          ...saved,
          key: '',
          options: [],
          closed: closedCard(saved, request, { wentOn, tapped })
        }
        if ((await this.deps.put(intent, card, saved.ref)) === null) {
          return SIGNED_OUT
        }
      }
      return { ok: true, value: { status: 'retired', cycle, revision } }
    }
    const shown = wordsOf(request.title, request.content)
    const key = cardKey(itemUid, request.askEventId)
    const ref = await this.deps.put(intent, { ...shown, key }, saved?.ref)
    if (ref === null) {
      return SIGNED_OUT
    }
    const store = await this.deps.existingStore()
    await store?.setSlackIntentCard(
      itemUid,
      cycle,
      JSON.stringify({ ...shown, ref, ask: request.askEventId })
    )
    return { ok: true, value: { status: 'posted', cycle, revision } }
  }

  /** Records a tap as the owner's or an invited person's answer; false when the card is no longer the
   *  open question's. */
  async answer(tap: BotItemCardTap): Promise<boolean> {
    const target = parseBotItemCardKey(tap.key)
    const store = target && (await this.deps.existingStore())
    const open = (await store?.slackIntentsForItem(target!.uid))?.find((i) => i.state === 'open')
    const saved = open ? savedCard(open) : null
    if (!store || !open || !saved) {
      return false
    }
    const deps = this.deps.answerDeps()
    const hostId = await deps.hostId()
    const bot = deps.bot(tap.botId)
    if (
      !hostId ||
      !bot ||
      botWantsNoCards(bot) ||
      open.desiredEvent !== target?.ask ||
      saved.ask !== target.ask ||
      open.accountId !== tap.account ||
      open.botId !== tap.botId ||
      saved.ref !== tap.ref ||
      !saved.options[tap.index]
    ) {
      return false
    }
    const person = {
      accountId: `${open.source}:${tap.userId}`,
      name: tap.name?.trim() || 'Teammate'
    }
    const result = await this.deps.record(deps, {
      ...open,
      hostId,
      askEventId: open.desiredEvent,
      deliveryId: `${TAP_ID}${randomUUID()}`,
      answer: { mode: 'structured', answers: [{ optionIndices: [tap.index] }] },
      actor: tap.role === 'owner' ? { kind: 'owner' } : { kind: 'owner', person }
    })
    return result.outcome === 'accepted'
  }
}

let installed: LocalItemCards | null = null
export const localItemCards = (): LocalItemCards | null => installed
export function installLocalItemCards(cards: LocalItemCards | null): void {
  installed?.each((drain) => drain.dispose())
  installed = cards
}
