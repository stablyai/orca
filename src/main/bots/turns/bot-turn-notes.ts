// The notes Orca adds to a bot chat's turns, each scoped by whom the chat is for (botTurnScope): a
// turn lists only its own person's items, the owner's other chats, workers and questions go only
// where the owner may hear them, and a teammate's turn is told who is asking.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { type BotActiveWorkSection, NOTHING_LIVE_KEY } from '../chats/bot-active-work'
import { botIdleItemsNote, type BotTurnNoteRead } from '../items/bot-idle-items-note'
import { lookAroundIdleItemFacts } from '../look-around/bot-look-around-prompt'
import type { BotActiveWorkScope, BotActiveWorkTurn } from '../work/bot-active-work-read'
import {
  type BotItemAccess,
  botItemPeopleOfAudience,
  botItemsOfPeople
} from '../items/bot-item-access'
import type { BotTurnLists } from './bot-turn-lists'
import type { BotRecentChatsSection } from '../chats/bot-recent-chats'
import {
  type BotTurnAudience,
  type BotTurnTeam,
  botTurnAskerLine,
  botTurnScope,
  teamTurnLine
} from './bot-turn-audience'
import { botMessageTypist } from './bot-typed-in-orca'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_NOTE_TIMEOUT_MS } from '../work/bot-work-record'
import { botSessionCliCommand } from '../chats/bot-session-cli-command'
import { botNeedsYouInChatNote, botUnansweredQuestionNote } from './bot-unanswered-question-note'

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
    turn: BotActiveWorkTurn
  ) => Promise<BotActiveWorkSection>
  /** The agent, for who typed a turn's message (`botMessageTypist`). */
  bot: (botId: string) => Pick<Bot, 'shares'> | null
  /** How the bot works now, the host's default included. */
  choices: (botId: string) => BotWorkChoices
  /** Routes idle items to the chat they belong to; undefined while the chat records can't say. */
  routeIdleItems: (
    botId: string,
    sessionId: string,
    items: NonNullable<BotActiveWorkSection['idle']>
  ) => Parameters<typeof botIdleItemsNote>[3] | undefined
  /** The items this turn's mail is about (`mailItemUids`). */
  mailItemUids?: (from: AgentMessageSource) => readonly string[]
  /** Who from the team wrote this turn's message. */
  team?: (
    botId: string,
    sessionId: string,
    message: AgentJournalMessageItem
  ) => Promise<BotTurnTeam>
  /** Whom a Member asks for a change, by name. */
  adminNames?: (botId: string) => string[]
  ownerName?: () => string | null
  /** Whether this turn is a registered Look-around opening message. */
  isLookOpening?: (botId: string, sessionId: string, clientMessageId: string) => boolean
}

export type BotTurnNotes = {
  /** What the bot's other chats did lately (the owner's chats only), with the live work of the
   *  turn's person. */
  recentChats: (botId: string, sessionId: string) => Promise<BotTurnLists | null>
  /** Who is asking, when it isn't the owner; the every-fifth-turn note on questions the owner left
   *  unanswered; and the notes on an owner chat's own Needs you items and on In progress items
   *  nothing runs for (each once per chat until it changes). */
  turnNote: BotTurnNoteRead
}

/** Whose items a turn lists: only its own person's, the owner's turns included (his choice). */
const turnItems = (audience: BotTurnAudience): BotItemAccess =>
  botItemsOfPeople(botItemPeopleOfAudience(audience))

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
  const personTurns = new Map<string, number>()
  const idleSaid = new Map<string, Map<number, string>>()
  const needsYouSaid = new Map<string, string>()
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
      const audience = sources.audience(sessionId)
      const scope = botTurnScope(audience)
      const agent = sources.agent(botId, sessionId)
      const cliCommand = botSessionCliCommand(sessionId)
      const { questions } = botWorkChoiceTexts(sources.choices(botId))
      const automationRun = Boolean(message?.automationRun)
      const personTurn = Boolean(message && !message.from && !automationRun && !message.command)
      const unanswered = scope.ownerAsks
        ? botUnansweredQuestionNote(
            personTurns,
            sessionId,
            personTurn,
            recorded?.personTurns,
            questions.unanswered(cliCommand)
          )
        : null
      const work = await activeWorkSlot(botId, audience, { agent, cliCommand })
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
      const asker = botTurnAskerLine(
        audience,
        botMessageTypist(sources.bot(botId), message?.typedBy),
        agent
      )
      // A failed read drops this line, never the note; the bot's commands are checked again as they run.
      const team =
        message &&
        (await sources.team?.(botId, sessionId, message).catch((error: unknown) => {
          console.warn('[bots] could not read who from the team wrote in a turn', error)
          return null
        }))
      const role = team
        ? teamTurnLine(
            team,
            sources.adminNames?.(botId) ?? [],
            sources.ownerName?.() ?? null,
            agent
          )
        : null
      const items = work?.idle
      const lookItems = clientMessageId && work?.idleLookItems?.length ? work.idleLookItems : null
      let idle: ReturnType<typeof botIdleItemsNote> = null
      try {
        if (work) {
          // No idle items still routes, so the chat lineages drop what they watched.
          // Mail on an item is what gets the chat to act on it, so this turn isn't one that forgot it.
          const told = message?.from && items?.length ? sources.mailItemUids?.(message.from) : null
          const candidates = (items ?? []).filter(({ uid }) => !told?.includes(uid))
          const route = sources.routeIdleItems(botId, sessionId, candidates)
          idle = route
            ? botIdleItemsNote(
                idleSaid,
                sessionId,
                candidates,
                route,
                recorded?.idleItems,
                questions.askOwner
              )
            : null
        }
      } catch {
        idle = null
      }
      const lookFacts =
        lookItems && clientMessageId && sources.isLookOpening?.(botId, sessionId, clientMessageId)
          ? lookAroundIdleItemFacts(lookItems, agent)
          : null
      if (!unanswered && !needsYou && !idle && !lookFacts && !asker && !role) {
        return null
      }
      return {
        text: [unanswered?.text, needsYou?.text, idle?.text, lookFacts, asker, role]
          .filter(Boolean)
          .join('\n\n'),
        ...(idle?.idleKey ? { idleKey: idle.idleKey } : {}),
        ...(unanswered?.turns ? { turns: unanswered.turns } : {}),
        given: () => {
          unanswered?.given()
          needsYou?.given()
          idle?.given()
        },
        unsay: () => {
          needsYou?.unsay?.()
          idle?.unsay?.()
        }
      }
    }
  }
}
