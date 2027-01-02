// The notes Orca adds to a bot chat's turns, each scoped by whom the chat is for (botTurnScope): a
// turn lists only its own person's items, the owner's other chats, workers and questions go only
// where the owner may hear them, and a teammate's turn is told who is asking.
import { withTimeout, withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { type BotActiveWorkSection, NOTHING_LIVE_KEY } from '../chats/bot-active-work'
import type { BotIdleDigestState } from '../items/bot-idle-items-digest'
import { botIdleItemsNote, type BotTurnNoteRead } from '../items/bot-idle-items-note'
import type { ReadStoppedItem, readStoppedItem } from '../items/bot-stopped-item'
import { lookAroundIdleItemFacts } from '../look-around/bot-look-around-prompt'
import type { BotActiveWorkScope, BotActiveWorkTurn } from '../work/bot-active-work-read'
import {
  type BotItemAccess,
  botItemPeopleOfAudience,
  botItemsOfPeople
} from '../items/bot-item-access'
import type { BotTurnLists } from './bot-turn-lists'
import type { BotRecentChatsSection } from '../chats/bot-recent-chats'
import { type BotTurnAudience, botTurnAskerLine, botTurnScope } from './bot-turn-audience'
import { botMessageTypist } from './bot-typed-in-orca'
import type { Bot, BotAgent } from '#shared/bot-types'
import { botSystemWakeThrottleMs } from '#shared/bots/settings/bot-system-wake-policy'
import type { BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_NOTE_TIMEOUT_MS } from '../work/bot-work-record'
import { botSessionCliCommand } from '../chats/bot-session-cli-command'
import { botContextSizeHint } from './bot-context-size-hint'
import {
  type BotPersonTurnsState,
  botNeedsYouInChatNote,
  botUnansweredQuestionNote
} from './bot-unanswered-question-note'

type BotTurnNoteSources = {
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
    turn: BotActiveWorkTurn
  ) => Promise<BotActiveWorkSection>
  /** The agent, for who typed a turn's message (`botMessageTypist`) and wake throttle policy. */
  bot: (botId: string) => Pick<Bot, 'shares' | 'systemWakeThrottle'> | null
  /** How the bot works now, the host's default included. */
  choices: (botId: string) => BotWorkChoices
  /** The chat's eligible stale In-progress items, for a turn Orca started (`readStoppedItem`). */
  stoppedItem: (turn: Parameters<typeof readStoppedItem>[1]) => ReadStoppedItem
  /** Whether this turn is a registered Look-around opening message. */
  isLookOpening?: (botId: string, sessionId: string, clientMessageId: string) => boolean
  /** Latest context tokens (retained facts with live overlay applied) when known. */
  contextTokens?: (sessionId: string) => number | null | Promise<number | null>
  /** Clock for deterministic throttling tests; defaults to `Date.now`. */
  now?: () => number
}

export type BotTurnNotes = {
  /** What the bot's other chats did lately (the owner's chats only), with the live work of the
   *  turn's person. */
  recentChats: (botId: string, sessionId: string) => Promise<BotTurnLists | null>
  /** Who is asking, when it isn't the owner; the throttled note on questions the owner left
   *  unanswered; and the notes on an owner chat's own Needs you items (once per chat until
   *  they change), a periodic context-size hint, and, in a turn Orca started, a batched digest
   *  of stale In-progress items. */
  turnNote: BotTurnNoteRead
}

/** Whose items a turn lists: only its own person's, the owner's turns included (his choice). */
const turnItems = (audience: BotTurnAudience): BotItemAccess =>
  botItemsOfPeople(botItemPeopleOfAudience(audience))

/** A report, a wait, mail or an automation opened the turn. A person's words on an item come as mail
 *  too, which `readStoppedItem` tells. */
const startedByOrca = (message: Parameters<BotTurnNoteRead>[2]): boolean =>
  Boolean(message?.from || message?.automationRun || message?.memorySource)

export function createBotTurnNotes(sources: BotTurnNoteSources): BotTurnNotes {
  // A slow or failed read keeps what the chat last got (undefined).
  const activeWorkSlot = (
    botId: string,
    audience: BotTurnAudience,
    turn: BotActiveWorkTurn
  ): Promise<BotActiveWorkSection | undefined> =>
    withTimeout<BotActiveWorkSection | undefined>(
      sources.activeWork(
        botId,
        { items: turnItems(audience), workers: botTurnScope(audience).ownerWork },
        turn
      ),
      BOT_WORK_NOTE_TIMEOUT_MS,
      undefined
    )
  const personTurns = new Map<string, BotPersonTurnsState>()
  const idleSaid = new Map<string, BotIdleDigestState>()
  const needsYouSaid = new Map<string, string>()
  const contextHinted = new Map<string, number>()
  const clock = sources.now ?? Date.now
  return {
    // A stalled read never holds a message back: past the bound, this turn goes without it.
    recentChats: async (botId, sessionId) => {
      const audience = sources.audience(sessionId)
      const agent = sources.agent(botId, sessionId)
      const [chats, work] = await Promise.all([
        botTurnScope(audience).ownerChats
          ? withTimeout(
              sources.recentChats(botId, sessionId, agent),
              BOT_WORK_NOTE_TIMEOUT_MS,
              undefined
            )
          : undefined,
        activeWorkSlot(botId, audience, { agent, cliCommand: botSessionCliCommand(sessionId) })
      ])
      return {
        chats,
        work: work?.key === NOTHING_LIVE_KEY ? null : work,
        scope: botItemPeopleOfAudience(audience)?.toSorted()
      }
    },
    // Like the recent chats: a failed or stalled read means no note this turn, never a held message.
    turnNote: async (sessionId, botId, message, clientMessageId, recorded) => {
      const now = clock()
      const audience = sources.audience(sessionId)
      const scope = botTurnScope(audience)
      const agent = sources.agent(botId, sessionId)
      const cliCommand = botSessionCliCommand(sessionId)
      const bot = sources.bot(botId)
      const cooldownMs = botSystemWakeThrottleMs(bot?.systemWakeThrottle)
      const { questions } = botWorkChoiceTexts(sources.choices(botId))
      const automationRun = Boolean(message?.automationRun)
      const personTurn = Boolean(message && !message.from && !automationRun && !message.command)
      const unanswered = scope.ownerAsks
        ? botUnansweredQuestionNote(
            personTurns,
            sessionId,
            personTurn,
            recorded?.personTurns,
            questions.unanswered(cliCommand),
            { now, cooldownMs }
          )
        : null
      const [work, contextTokensResult] = await Promise.all([
        activeWorkSlot(botId, audience, { agent, cliCommand }),
        sources.contextTokens
          ? withTimeoutResult(
              Promise.resolve().then(() => sources.contextTokens?.(sessionId) ?? null),
              BOT_WORK_NOTE_TIMEOUT_MS
            )
          : Promise.resolve({ ok: false } as const)
      ])
      const needsYou =
        !automationRun && work?.needsYou && scope.ownerAsks
          ? botNeedsYouInChatNote(
              needsYouSaid,
              sessionId,
              work.needsYou,
              cliCommand,
              questions.openAsks
            )
          : null
      // Who asks: this message's typist when that isn't whom the chat is for, else the chat's person.
      const asker = botTurnAskerLine(audience, botMessageTypist(bot, message?.typedBy), agent)
      const lookItems = clientMessageId && work?.idleLookItems?.length ? work.idleLookItems : null
      const idle = startedByOrca(message)
        ? await withTimeout(
            botIdleItemsNote(
              idleSaid,
              sessionId,
              recorded?.idleItems,
              sources.stoppedItem({
                botId,
                sessionId,
                access: turnItems(audience),
                agent,
                from: message?.from,
                now: clock,
                cooldownMs: cooldownMs ?? 0
              }),
              { now, cooldownMs, cliCommand }
            ),
            BOT_WORK_NOTE_TIMEOUT_MS,
            null
          ).catch(() => null)
        : null
      // Only update or reset the context-size hint bucket on a confirmed read, never on timeout/error.
      const contextHint = contextTokensResult.ok
        ? botContextSizeHint(contextHinted, sessionId, contextTokensResult.value)
        : null
      const lookFacts =
        lookItems && clientMessageId && sources.isLookOpening?.(botId, sessionId, clientMessageId)
          ? lookAroundIdleItemFacts(lookItems, agent)
          : null
      if (!unanswered && !needsYou && !idle && !contextHint && !lookFacts && !asker) {
        return null
      }
      return {
        text: [unanswered?.text, needsYou?.text, idle?.text, contextHint?.text, lookFacts, asker]
          .filter(Boolean)
          .join('\n\n'),
        ...(idle?.idleKey ? { idleKey: idle.idleKey } : {}),
        ...(unanswered?.turns ? { turns: unanswered.turns } : {}),
        given: () => {
          unanswered?.given()
          needsYou?.given()
          idle?.given()
          contextHint?.given()
        },
        unsay: () => {
          needsYou?.unsay?.()
          contextHint?.unsay?.()
          const idleUnsaid = idle?.unsay?.()
          const unansweredUnsaid = unanswered?.unsay?.()
          if (!idleUnsaid?.idleItems && !unansweredUnsaid?.personTurns) {
            return undefined
          }
          return {
            ...(idleUnsaid?.idleItems ? { idleItems: idleUnsaid.idleItems } : {}),
            ...(unansweredUnsaid?.personTurns ? { personTurns: unansweredUnsaid.personTurns } : {})
          }
        }
      }
    }
  }
}
