// The notes Orca adds to a bot chat's turns, each scoped by whom the chat is for (botTurnScope): a
// turn lists only its own person's items, the owner's other chats, workers and questions go only
// where the owner may hear them, and a teammate's turn is told who is asking.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { type BotActiveWorkSection, NOTHING_LIVE_KEY } from '../chats/bot-active-work'
import {
  botIdleItemsNote,
  type BotTurnNote,
  type BotTurnNoteRead
} from '../items/bot-idle-items-note'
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
import type { BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import { hasOwnerSourcedBotItemMail } from '#shared/bots/items/bot-item-owner'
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
  /** Whether this turn is a registered Look-around opening message. */
  isLookOpening?: (botId: string, sessionId: string, clientMessageId: string) => boolean
}

export type BotTurnNotes = {
  /** What the bot's other chats did lately (the owner's chats only), with the live work of the
   *  turn's person. */
  recentChats: (botId: string, sessionId: string) => Promise<BotTurnLists | null>
  /** Who is asking, when it isn't the owner; the every-fifth-turn note on questions the owner left
   *  unanswered; and the note on In progress items nothing runs for (once per chat until it
   *  changes). */
  turnNote: BotTurnNoteRead
  /** An owner chat's Needs you items, once until they change, for a message with the owner's words:
   *  one that opens a turn or joins it, or mail with what they did on an item. */
  needsYouNote: (
    sessionId: string,
    botId: string,
    message: AgentJournalMessageItem
  ) => Promise<BotTurnNote | null>
  /** The chat may have lost what it was told. */
  forgetNeedsYou: (sessionId: string) => void
}

/** Whose items a turn lists: only its own person's, the owner's turns included (his choice). */
const turnItems = (audience: BotTurnAudience): BotItemAccess =>
  botItemsOfPeople(botItemPeopleOfAudience(audience))

const isPersonTurn = (message: Parameters<BotTurnNoteRead>[2]): boolean =>
  Boolean(message && !message.from && !message.automationRun && !message.command)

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
    needsYouNote: async (sessionId, botId, message) => {
      const audience = sources.audience(sessionId)
      const typist = botMessageTypist(sources.bot(botId), message.typedBy)
      // Not Orca's own continue, a background run, or an agent's or a teammate's words.
      const typed =
        isPersonTurn(message) &&
        message.origin !== 'restart-continuation' &&
        (!message.memorySource || message.asker) &&
        message.typedBy?.by !== 'agent' &&
        (typist === null || typist === 'owner')
      const words = typed || hasOwnerSourcedBotItemMail(message.from)
      if (!words || !botTurnScope(audience).ownerAsks) {
        return null
      }
      const cliCommand = botSessionCliCommand(sessionId)
      const agent = sources.agent(botId, sessionId)
      const work = await activeWorkSlot(botId, audience, { agent, cliCommand })
      const { openAsks } = botWorkChoiceTexts(sources.choices(botId)).questions
      return botNeedsYouInChatNote(
        needsYouSaid,
        sessionId,
        work?.needsYou ?? [],
        cliCommand,
        openAsks
      )
    },
    forgetNeedsYou: (sessionId) => void needsYouSaid.delete(sessionId),
    // Like the recent chats: a failed or stalled read means no note this turn, never a held message.
    turnNote: async (sessionId, botId, message, clientMessageId, recorded) => {
      const audience = sources.audience(sessionId)
      const scope = botTurnScope(audience)
      const agent = sources.agent(botId, sessionId)
      const cliCommand = botSessionCliCommand(sessionId)
      const { questions } = botWorkChoiceTexts(sources.choices(botId))
      const personTurn = isPersonTurn(message)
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
      // Who asks: this message's typist when that isn't whom the chat is for, else the chat's person.
      const asker = botTurnAskerLine(
        audience,
        botMessageTypist(sources.bot(botId), message?.typedBy),
        agent
      )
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
      if (!unanswered && !idle && !lookFacts && !asker) {
        return null
      }
      return {
        text: [unanswered?.text, idle?.text, lookFacts, asker].filter(Boolean).join('\n\n'),
        ...(idle?.idleKey ? { idleKey: idle.idleKey } : {}),
        ...(unanswered?.turns ? { turns: unanswered.turns } : {}),
        given: () => {
          unanswered?.given()
          idle?.given()
        },
        unsay: () => idle?.unsay?.()
      }
    }
  }
}
