// The notes Orca adds to a bot chat's turns, each scoped by whom the chat is for (botTurnScope): a
// turn lists only its own person's items, the owner's other chats, workers and questions go only
// where the owner may hear them, and a teammate's turn is told who is asking.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import {
  type BotActiveWorkSection,
  botIdleItemsNote,
  type BotTurnNoteRead,
  NOTHING_LIVE_KEY
} from './bot-active-work'
import { lookAroundIdleItemFacts } from './bot-look-around-prompt'
import type { BotActiveWorkScope } from './bot-active-work-read'
import { type BotItemAccess, botItemPeopleOfAudience, botItemsOfPeople } from './bot-item-access'
import type { BotRecentChatsSection } from './bot-recent-chats'
import { type BotTurnAudience, botTurnAskerLine, botTurnScope } from './bot-turn-audience'
import { botMessageTypist } from './bot-typed-in-orca'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { BOT_WORK_NOTE_TIMEOUT_MS } from './bot-work-record'
import {
  botNeedsYouInChatNote,
  createBotUnansweredQuestionNote
} from './bot-unanswered-question-note'

export type BotTurnNoteSources = {
  audience: (sessionId: string) => BotTurnAudience
  /** The agent the chat runs on, which quotes others' words its own way; undefined when unknown. */
  agent: (botId: string, sessionId: string) => BotAgent | undefined
  recentChats: (
    botId: string,
    sessionId: string,
    agent: BotAgent | undefined
  ) => Promise<BotRecentChatsSection | null>
  activeWork: (
    botId: string,
    scope: BotActiveWorkScope,
    agent: BotAgent | undefined
  ) => Promise<BotActiveWorkSection>
  /** How many of the chat's turns have ended; rejects when the journal can't say. */
  endedTurns: (sessionId: string) => Promise<number>
  /** The agent, for who typed a turn's message (`botMessageTypist`). */
  bot: (botId: string) => Pick<Bot, 'shares'> | null
  /** Routes idle items to the chat they belong to; undefined while the chat records can't say. */
  routeIdleItems: (
    botId: string,
    sessionId: string,
    items: NonNullable<BotActiveWorkSection['idle']>
  ) => Parameters<typeof botIdleItemsNote>[3] | undefined
  /** Whether this turn is a registered Look-around opening message. */
  isLookOpening?: (botId: string, sessionId: string, clientMessageId: string) => boolean
}

export type BotTurnNotes = {
  /** What the bot's other chats did lately (the owner's chats only), with the live work of the
   *  turn's person. Each list diffs against the key last delivered to this chat. */
  recentChats: (
    botId: string,
    sessionId: string,
    deliveredKey?: string | null
  ) => Promise<BotRecentChatsSection | null>
  /** Who is asking, when it isn't the owner; the every-fifth-turn note on questions the owner left
   *  unanswered; and the notes on an owner chat's own Needs you items and on In progress items
   *  nothing runs for (each once per chat until it changes). */
  turnNote: BotTurnNoteRead
}

/** Whose items a turn lists: only its own person's, the owner's turns included (his choice). */
const turnItems = (audience: BotTurnAudience): BotItemAccess =>
  botItemsOfPeople(botItemPeopleOfAudience(audience))

const FEEDS_MEMO_MAX = 500

/** Last read section of each slot, by chat. A timed-out read reuses it; delivery is the combined key. */
export type TurnSectionsMemo = Map<string, (BotActiveWorkSection | null)[]>

/** Chats with a nothing-live notice said but not yet confirmed by delivery (resume may clear the key). */
export type PendingNothingLive = Set<string>

/** Slot keys from the combined key last delivered to this chat; null when there is none. */
function deliveredSlotKeys(deliveredKey: string | null): readonly (string | null)[] | null {
  if (deliveredKey === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(deliveredKey)
    if (!Array.isArray(parsed)) {
      return null
    }
    return parsed.map((key) => (typeof key === 'string' ? key : null))
  } catch {
    return null
  }
}

/**
 * A turn's sections as one. Each slot is said only when its key differs from the key last delivered
 * to that chat, so one list changing does not repeat the other. A slot whose read timed out
 * (undefined) keeps what the chat last got, so a slow read neither flips the key nor hides what it
 * knows; a nothing-live section is said only to a chat that last heard of live work. A null slot
 * keeps its delivered key, so a dropped read does not make the next successful read look new.
 */
export function joinedTurnSections(
  memo: TurnSectionsMemo,
  sessionId: string,
  fresh: readonly (BotActiveWorkSection | null | undefined)[],
  deliveredKey: string | null = null,
  pendingNothingLive: PendingNothingLive = new Set()
): BotActiveWorkSection | null {
  const before = memo.get(sessionId) ?? []
  const slots = fresh.map((section, index) =>
    section === undefined ? (before[index] ?? null) : section
  )
  const delivered = deliveredSlotKeys(deliveredKey)
  // Delivery that already includes nothing-live confirms the clear; resume may later null the key.
  if (delivered?.includes(NOTHING_LIVE_KEY)) {
    pendingNothingLive.delete(sessionId)
  }
  const said = slots.filter((section, index): section is BotActiveWorkSection => {
    if (section === null) {
      return false
    }
    // No delivery yet: say every eligible slot, including after a launch resets the key.
    // Once a key was delivered, diff against that, not the last read, so a missed send retries.
    // A confirmed clear must not re-fire after resume only because memo still holds nothing-live;
    // pendingNothingLive tracks a clear that was said but not yet confirmed by delivery.
    const heard = delivered === null ? (before[index]?.key ?? null) : (delivered[index] ?? null)
    if (section.key === NOTHING_LIVE_KEY) {
      if (heard === null) {
        return false
      }
      if (heard === NOTHING_LIVE_KEY) {
        return delivered === null && pendingNothingLive.has(sessionId)
      }
    }
    return delivered === null || section.key !== heard
  })
  if (said.some((section) => section.key === NOTHING_LIVE_KEY)) {
    pendingNothingLive.add(sessionId)
  }
  // An ordinary empty read that never cleared live work must not look like a pending clear.
  const stored = slots.map((section, index) => {
    if (
      section !== null &&
      section.key === NOTHING_LIVE_KEY &&
      !said.includes(section) &&
      (delivered === null ? (before[index]?.key ?? null) : (delivered[index] ?? null)) === null
    ) {
      return null
    }
    return section
  })
  memo.delete(sessionId)
  memo.set(sessionId, stored)
  if (memo.size > FEEDS_MEMO_MAX) {
    memo.delete(memo.keys().next().value ?? '')
  }
  if (said.length === 0) {
    return null
  }
  // Use `stored` so a suppressed empty live-work slot does not land in the
  // delivered key and later look like a pending clear after resume.
  const key = JSON.stringify(
    stored.map((section, index) =>
      section !== null
        ? section.key
        : typeof delivered?.[index] === 'string'
          ? delivered[index]
          : null
    )
  )
  return {
    text: said.map(({ text }) => text).join('\n\n'),
    key,
    // given() may run before the next read sees the confirmed key (resume nulls it first).
    given: () => {
      if (deliveredSlotKeys(key)?.includes(NOTHING_LIVE_KEY)) {
        pendingNothingLive.delete(sessionId)
      }
    }
  }
}

export function createBotTurnNotes(sources: BotTurnNoteSources): BotTurnNotes {
  const unansweredQuestionNote = createBotUnansweredQuestionNote(sources.endedTurns)
  // A slow or failed read keeps what the chat last got (undefined).
  const activeWorkSlot = (
    botId: string,
    audience: BotTurnAudience,
    agent: BotAgent | undefined
  ): Promise<BotActiveWorkSection | undefined> =>
    withTimeout<BotActiveWorkSection | undefined>(
      sources.activeWork(
        botId,
        { items: turnItems(audience), workers: botTurnScope(audience).ownerWork },
        agent
      ),
      BOT_WORK_NOTE_TIMEOUT_MS,
      undefined
    )
  const sections: TurnSectionsMemo = new Map()
  const pendingNothingLive: PendingNothingLive = new Set()
  const idleSaid = new Map<string, Map<number, string>>()
  const needsYouSaid = new Map<string, string>()
  return {
    // A stalled read never holds a message back: past the bound, this turn goes without it.
    recentChats: async (botId, sessionId, deliveredKey) => {
      const audience = sources.audience(sessionId)
      const agent = sources.agent(botId, sessionId)
      return joinedTurnSections(
        sections,
        sessionId,
        await Promise.all([
          // A slow read drops the recent chats (null).
          botTurnScope(audience).ownerWork
            ? withTimeout(
                sources.recentChats(botId, sessionId, agent),
                BOT_WORK_NOTE_TIMEOUT_MS,
                null
              )
            : null,
          activeWorkSlot(botId, audience, agent)
        ]),
        deliveredKey ?? null,
        pendingNothingLive
      )
    },
    // Like the recent chats: a failed or stalled read means no note this turn, never a held message.
    turnNote: async (sessionId, botId, message, clientMessageId) => {
      const audience = sources.audience(sessionId)
      const scope = botTurnScope(audience)
      const agent = sources.agent(botId, sessionId)
      const automationRun = Boolean(message?.automationRun)
      const [unanswered, work] = await Promise.all([
        scope.ownerAsks && !automationRun
          ? withTimeout(
              unansweredQuestionNote(sessionId).catch(() => null),
              BOT_WORK_NOTE_TIMEOUT_MS,
              null
            )
          : null,
        activeWorkSlot(botId, audience, agent)
      ])
      const needsYou =
        !automationRun && work?.needsYou && scope.ownerAsks
          ? botNeedsYouInChatNote(needsYouSaid, sessionId, work.needsYou)
          : null
      // Who asks: this message's typist when that isn't whom the chat is for, else the chat's person.
      const asker = botTurnAskerLine(
        audience,
        botMessageTypist(sources.bot(botId), message?.typedBy),
        agent
      )
      const items = work?.idle
      const lookItems = clientMessageId && work?.idleLookItems?.length ? work.idleLookItems : null
      let idle: ReturnType<typeof botIdleItemsNote> = null
      if (!unanswered && !needsYou && !work && !asker) {
        return null
      }
      return {
        get text() {
          try {
            if (work) {
              // No idle items still routes, so the chat lineages drop what they watched.
              const candidates = items ?? []
              const route = sources.routeIdleItems(botId, sessionId, candidates)
              idle = route ? botIdleItemsNote(idleSaid, sessionId, candidates, route) : null
            }
          } catch {
            idle = null
          }
          const lookFacts =
            lookItems &&
            clientMessageId &&
            sources.isLookOpening?.(botId, sessionId, clientMessageId)
              ? lookAroundIdleItemFacts(lookItems, agent)
              : null
          return [unanswered, needsYou?.text, idle?.text, lookFacts, asker]
            .filter(Boolean)
            .join('\n\n')
        },
        given: () => {
          needsYou?.given()
          idle?.given()
        }
      }
    }
  }
}
