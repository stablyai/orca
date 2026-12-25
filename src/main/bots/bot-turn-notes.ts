// The notes Orca adds to a bot chat's turns, each scoped by whom the chat is for (botTurnScope): a
// turn lists only its own person's items, the owner's other chats, workers and questions go only
// where the owner may hear them, and a teammate's turn is told who is asking.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { type BotActiveWorkSection, NOTHING_LIVE_KEY } from './bot-active-work'
import { botIdleItemsNote, type BotTurnNoteRead } from './bot-idle-items-note'
import { lookAroundIdleItemFacts } from './bot-look-around-prompt'
import type { BotActiveWorkScope, BotActiveWorkTurn } from './bot-active-work-read'
import { type BotItemAccess, botItemPeopleOfAudience, botItemsOfPeople } from './bot-item-access'
import type { BotTurnLists } from './bot-turn-lists'
import type { BotRecentChatsSection } from './bot-recent-chats'
import { type BotTurnAudience, botTurnAskerLine, botTurnScope } from './bot-turn-audience'
import { botMessageTypist } from './bot-typed-in-orca'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { BOT_WORK_NOTE_TIMEOUT_MS } from './bot-work-record'
import { botSessionCliCommand } from './bot-session-cli-command'
import {
  botNeedsYouInChatNote,
  botUnansweredQuestionNote,
  chatRoot
} from './bot-unanswered-question-note'
import type { BotChatContextScope } from '../../shared/bots/bot-chat-context'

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
  /** Routes idle items to the chat they belong to; undefined while the chat records can't say. */
  routeIdleItems: (
    botId: string,
    sessionId: string,
    items: NonNullable<BotActiveWorkSection['idle']>
  ) => Parameters<typeof botIdleItemsNote>[3] | undefined
  /** Whether this turn is a registered Look-around opening message. */
  isLookOpening?: (botId: string, sessionId: string, clientMessageId: string) => boolean
  /** What the owner chose this chat hears of the bot's other work (`orca bot chats context`);
   *  absent or unreadable is `all`. */
  chatContext?: (botId: string, sessionId: string) => BotChatContextScope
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

/** Told once when an owner chat's context is narrowed, so the agent knows why the rest went quiet. */
export function botChatContextNote(
  scope: Exclude<BotChatContextScope, 'all'>,
  cliCommand: string
): BotActiveWorkSection {
  const rest = `\`${cliCommand} bot chats\` and \`${cliCommand} bot item list\` still show the rest when your owner asks for it; don't bring up other chats' topics on your own. \`${cliCommand} bot chats context all\` undoes it.`
  return {
    text:
      scope === 'own'
        ? `[Orca: your owner set this chat to hear only the work it is involved in (its items, handoffs it made, workers it started), not your other chats or their work. ${rest}]`
        : `[Orca: your owner set this chat apart: it no longer hears of your other chats or your live work. ${rest}]`,
    key: `context:${scope}`
  }
}

/** The chat's context: only an owner chat's can be narrowed, and a failed read is `all`. */
function chatContextOf(
  sources: BotTurnNoteSources,
  audience: BotTurnAudience,
  botId: string,
  sessionId: string
): BotChatContextScope {
  if (audience.kind !== 'owner' || !sources.chatContext) {
    return 'all'
  }
  try {
    return sources.chatContext(botId, sessionId)
  } catch {
    return 'all'
  }
}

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
      const cliCommand = botSessionCliCommand(sessionId)
      const context = chatContextOf(sources, audience, botId, sessionId)
      if (context !== 'all') {
        // The explanation rides the chats slot, so it is said once per setting and not whenever the
        // work changes. A slow own-work read (undefined) leaves the chat with what it last heard.
        const work =
          context === 'own'
            ? await withTimeout<BotActiveWorkSection | undefined>(
                sources.activeWork(
                  botId,
                  {
                    items: turnItems(audience),
                    workers: true,
                    chatIds: [...new Set([chatRoot(sessionId), sessionId])]
                  },
                  { agent, cliCommand }
                ),
                BOT_WORK_NOTE_TIMEOUT_MS,
                undefined
              ).catch(() => undefined)
            : undefined
        return {
          chats: botChatContextNote(context, cliCommand),
          ...(work ? { work } : {}),
          scope: botItemPeopleOfAudience(audience)?.toSorted()
        }
      }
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
      const automationRun = Boolean(message?.automationRun)
      const personTurn = Boolean(message && !message.from && !automationRun && !message.command)
      const unanswered = scope.ownerAsks
        ? botUnansweredQuestionNote(
            personTurns,
            sessionId,
            personTurn,
            recorded?.personTurns,
            cliCommand
          )
        : null
      const work = await activeWorkSlot(botId, audience, { agent, cliCommand })
      const needsYou =
        !automationRun && work?.needsYou && scope.ownerAsks
          ? botNeedsYouInChatNote(needsYouSaid, sessionId, work.needsYou, cliCommand)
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
      try {
        if (work) {
          // No idle items still routes, so the chat lineages drop what they watched.
          const candidates = items ?? []
          const route = sources.routeIdleItems(botId, sessionId, candidates)
          idle = route
            ? botIdleItemsNote(idleSaid, sessionId, candidates, route, recorded?.idleItems)
            : null
        }
      } catch {
        idle = null
      }
      const lookFacts =
        lookItems && clientMessageId && sources.isLookOpening?.(botId, sessionId, clientMessageId)
          ? lookAroundIdleItemFacts(lookItems, agent)
          : null
      if (!unanswered && !needsYou && !idle && !lookFacts && !asker) {
        return null
      }
      return {
        text: [unanswered?.text, needsYou?.text, idle?.text, lookFacts, asker]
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
