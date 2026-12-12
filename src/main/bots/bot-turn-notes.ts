// The notes Orca adds to a bot chat's turns, each scoped by whom the chat is for (botTurnScope): a
// turn lists only its own person's items, the owner's other chats, workers and questions go only
// where the owner may hear them, and a teammate's turn is told who is asking.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import {
  type BotActiveWorkSection,
  botIdleItemsNote,
  type BotTurnNoteRead,
  joinedTurnSections,
  type TurnSectionsMemo
} from './bot-active-work'
import { lookAroundIdleItemFacts } from './bot-look-around-prompt'
import type { BotActiveWorkScope } from './bot-active-work-read'
import { type BotItemAccess, botItemPeopleOfAudience, botItemsOfPeople } from './bot-item-access'
import { botRecentChatsSnapshotKey, type BotRecentChatsRead } from './bot-recent-chats'
import { type BotTurnAudience, botTurnAskerLine, botTurnScope } from './bot-turn-audience'
import { botMessageTypist } from './bot-typed-in-orca'
import type { Bot } from '../../shared/bot-types'
import { BOT_WORK_NOTE_TIMEOUT_MS } from './bot-work-record'
import {
  botNeedsYouInChatNote,
  createBotUnansweredQuestionNote
} from './bot-unanswered-question-note'

export type BotTurnNoteSources = {
  audience: (sessionId: string) => BotTurnAudience
  recentChats: BotRecentChatsRead
  activeWork: (botId: string, scope: BotActiveWorkScope) => Promise<BotActiveWorkSection>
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
   *  turn's person, resent when either changes. */
  recentChats: BotRecentChatsRead
  /** Who is asking, when it isn't the owner; the every-fifth-turn note on questions the owner left
   *  unanswered; and the notes on an owner chat's own Needs you items and on In progress items
   *  nothing runs for (each once per chat until it changes). */
  turnNote: BotTurnNoteRead
}

/** Whose items a turn lists: only its own person's, the owner's turns included (his choice). */
const turnItems = (audience: BotTurnAudience): BotItemAccess =>
  botItemsOfPeople(botItemPeopleOfAudience(audience))

export function createBotTurnNotes(sources: BotTurnNoteSources): BotTurnNotes {
  const unansweredQuestionNote = createBotUnansweredQuestionNote(sources.endedTurns)
  // A slow or failed read keeps what the chat last got (undefined).
  const activeWorkSlot = (
    botId: string,
    audience: BotTurnAudience
  ): Promise<BotActiveWorkSection | undefined> =>
    withTimeout<BotActiveWorkSection | undefined>(
      sources.activeWork(botId, {
        items: turnItems(audience),
        workers: botTurnScope(audience).ownerWork
      }),
      BOT_WORK_NOTE_TIMEOUT_MS,
      undefined
    )
  const sections: TurnSectionsMemo = new Map()
  const idleSaid = new Map<string, Map<number, string>>()
  const needsYouSaid = new Map<string, string>()
  return {
    // A stalled read never holds a message back: past the bound, this turn goes without it.
    recentChats: async (botId, sessionId, previous) => {
      const audience = sources.audience(sessionId)
      const ownerWork = botTurnScope(audience).ownerWork
      const [chats, work] = await Promise.all([
        // A slow read drops the recent chats (null).
        ownerWork
          ? withTimeout(
              sources.recentChats(botId, sessionId, previous),
              BOT_WORK_NOTE_TIMEOUT_MS,
              null
            )
          : null,
        activeWorkSlot(botId, audience)
      ])
      const recentSlot =
        chats ??
        (ownerWork && previous ? { text: '', key: botRecentChatsSnapshotKey(previous) } : null)
      const joined = joinedTurnSections(sections, sessionId, [recentSlot, work])
      return joined && chats?.snapshot !== undefined
        ? { ...joined, snapshot: chats.snapshot }
        : joined
    },
    // Like the recent chats: a failed or stalled read means no note this turn, never a held message.
    turnNote: async (sessionId, botId, message, clientMessageId) => {
      const audience = sources.audience(sessionId)
      const scope = botTurnScope(audience)
      const automationRun = Boolean(message?.automationRun)
      const [unanswered, work] = await Promise.all([
        scope.ownerAsks && !automationRun
          ? withTimeout(
              unansweredQuestionNote(sessionId).catch(() => null),
              BOT_WORK_NOTE_TIMEOUT_MS,
              null
            )
          : null,
        activeWorkSlot(botId, audience)
      ])
      const needsYou =
        !automationRun && work?.needsYou && scope.ownerAsks
          ? botNeedsYouInChatNote(needsYouSaid, sessionId, work.needsYou)
          : null
      // Who asks: this message's typist when that isn't whom the chat is for, else the chat's person.
      const asker = botTurnAskerLine(
        audience,
        botMessageTypist(sources.bot(botId), message?.typedBy)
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
              ? lookAroundIdleItemFacts(lookItems)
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
