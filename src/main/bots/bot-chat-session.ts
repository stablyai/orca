// An agent's sessions are native chats in its home folder; each person it works with has one ongoing
// Home Chat: the owner's, shared with its direct messages, and one per teammate it is shared with.
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botHomeRootOf, type BotHomeHost } from './bot-home-chat-name'
import { botHomeOfChat, botWorkPersonOfChat } from './bot-conversation-acts-for'
import { assertCallerHomeOf } from './bot-home-caller'
import { botHome, botHomeActsFor, botHomeKey, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { adoptionRefusal, adoptionRefusalMessage, botHomeLifecycle } from './bot-home-lifecycle'
import { startBotSession } from './bot-chat-runtime'
import { requireStructuredHost } from './bot-structured-host'
import { InvalidArgumentError } from '../runtime/rpc/core'
export { BOT_CREATED_KICKOFF } from '../../shared/bot-created-kickoff'
export { requireStructuredHost } from './bot-structured-host'
import { deliver, type BotChatSender, type BotRunFields, type Delivered } from './bot-chat-delivery'
export { botMessageBody, type BotChatSender, type BotRunFields } from './bot-chat-delivery'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { StructuredAgentSessionCloseOutcome } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { BotController } from './bot-controller'
import {
  closeReplacedBotChat,
  dropReplacedChatMail,
  handOverReplacedBotChatRuns,
  isBotSessionThreadLinked
} from './bot-chat-replacement'
export { botOnAgent, botWorkspaceSelector, closeBotSession } from './bot-chat-replacement'
import type { QueuedCarryHost } from './bot-chat-queued-carry'
import {
  showBotSessionTab,
  syncBotSessionTabSnapshot,
  type BotSessionTabHost
} from './bot-session-tab-show'

export type BotChatHost = StructuredAgentTurnHost &
  BotHomeHost &
  QueuedCarryHost &
  BotSessionTabHost

export type BotChatDependencies = {
  bots: Pick<BotController, 'list' | 'setHome'>
  /** Installs the native-chat host on first use. */
  host: () => Promise<BotChatHost>
  /** Creates `sessionId` at rest, with its tab, in the agent's home, acting for the Home's person; its
   *  first message starts it. */
  createChat: (bot: Bot, sessionId: string, of: BotHomeOf) => Promise<void>
  /** Shows the owner's Home tab again if it was closed. */
  showTab: (bot: Bot, sessionId: string) => Promise<void>
  /** Whether the chat's tab is the one the agent's home has active. */
  isTabActive?: (bot: Bot, sessionId: string) => boolean
  /** Makes the chat's tab its workspace's active one without showing that workspace. */
  activateTab?: (bot: Bot, sessionId: string) => Promise<void>
  /** Repairs a persisted-visible tab missing from the live snapshot without reloading durable visibility. */
  syncVisibleTab?: (host: BotChatHost, bot: Bot, sessionId: string) => boolean
  /** Stops the Chat and removes its tab; its history stays. A close that cannot be proven keeps the tab. */
  closeChat: (
    sessionId: string
  ) => Promise<Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>>
  /** Hands active Runs and chat-bound waits from a replaced Home Chat to its replacement. */
  handOverRuns?: (
    bot: Bot,
    of: BotHomeOf,
    replacedSessionId: string | null,
    nextSessionId: string
  ) => Promise<void>
  /** Ends the mail a replaced Chat never read; its senders hear why it went unread. */
  dropUnreadMail: (
    bot: Bot,
    replacedSessionId: string | null,
    why?: 'new-chat' | 'moved-home'
  ) => Promise<void>
  /** True when the chat is linked to an external conversation thread. */
  isThreadLinked?: (sessionId: string) => boolean
  /** Whose Home the chat acts for, so a teammate's side chat never becomes the owner's Home. */
  homeOfChat?: (bot: Bot, sessionId: string) => BotHomeOf
  /** Whose chat it durably is, even when that teammate's share is gone; promotion requires owner. */
  workPersonOf?: (bot: Bot, sessionId: string) => BotHomeOf
}

// One change per Home at a time, so two first messages cannot each create one; two people's Homes
// never wait on each other. Sends into a named chat hold that chat's key, which a reset of it also takes.
const queues = new Map<string, Promise<void>>()
const homeLockKey = (botId: string, of: BotHomeOf) => `${botId}:${botHomeKey(of)}`
const sessionLockKey = (botId: string, root: string) => `${botId}:session:${root}`

export function botChatSessions(deps: BotChatDependencies) {
  const requireBot = (botId: string): Bot => {
    const bot = deps.bots.list().find((entry) => entry.id === botId)
    if (!bot) {
      throw new Error('bot_not_found')
    }
    return bot
  }

  const { replace, adopt, open } = botHomeLifecycle(deps)

  type Locked<T> = (host: BotChatHost, bot: Bot) => Promise<T> | T
  const underLock = <T>(key: string, botId: string, work: Locked<T>): Promise<T> =>
    runKeyedSerializedOperation(queues, key, async () => work(await deps.host(), requireBot(botId)))

  /** The owner's Home is shown again if its tab was closed. A teammate's is returned as it is: it
   *  takes mail with its tab closed, so nothing reopens a tab the owner closed. */
  const shown = async (
    host: BotChatHost,
    bot: Bot,
    of: BotHomeOf,
    sessionId: string
  ): Promise<string> => {
    // Already visible in the durable store: repair a missing live snapshot without reloading the host tab index.
    if (
      of === 'owner' &&
      (host.deps.store.isSessionTabVisible?.(sessionId) !== true ||
        deps.syncVisibleTab?.(host, bot, sessionId) === false)
    ) {
      await deps.showTab(bot, sessionId)
    }
    return sessionId
  }

  /** That person's Home session id, created on first use. */
  const ensure = (botId: string, of: BotHomeOf): Promise<string> =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) =>
      shown(host, bot, of, await open(host, bot, of))
    )

  /** Runs `work` on the Home as `ensure` gives it, holding its lock through it, so a reset cannot
   *  retire the Home between choosing it and mailing it. */
  const withChat = <T>(
    botId: string,
    of: BotHomeOf,
    work: (sessionId: string) => Promise<T> | T
  ): Promise<T> =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) =>
      work(await shown(host, bot, of, await open(host, bot, of)))
    )

  /** Starts a new Home for that person; the old conversation stops and leaves the tab bar but stays
   *  in history. Holds the retired Home's session key too, so a send into it can't race the close. */
  const reset = (botId: string, of: BotHomeOf, caller: string | null = null): Promise<string> =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) => {
      // Recheck under the lock: a queued promotion may have moved the owner's Home since the caller was read.
      assertCallerHomeOf(host, bot, of, caller, 'start a new Home Chat')
      const retiring = botHome(bot, of)
      const key = sessionLockKey(botId, retiring ? botHomeRootOf(host)(retiring) : '')
      const sessionId = await runKeyedSerializedOperation(queues, key, () => replace(host, bot, of))
      return shown(host, bot, of, sessionId)
    })

  /** Makes an existing chat the owner's Home Chat; the one it replaces stops and stays in history. */
  const promote = (
    botId: string,
    sessionId: string,
    caller: string | null,
    resolveTarget: (bot: Bot, sessionId: string) => { sessionId: string } | null
  ): Promise<string> =>
    underLock(homeLockKey(botId, 'owner'), botId, async (host, bot) => {
      const rootOf = botHomeRootOf(host)
      assertCallerHomeOf(host, bot, 'owner', caller, 'make another chat its Home Chat')
      const home = botHome(bot, 'owner')
      if (!home) {
        throw new InvalidArgumentError('This bot has no Home Chat to replace; open it first.')
      }
      const target = resolveTarget(bot, sessionId)
      if (!target) {
        throw new InvalidArgumentError('No chat of this bot takes mail with that id.')
      }
      // Already this Home: show the live session and retire nothing, including on a retry.
      if (rootOf(target.sessionId) === rootOf(home)) {
        return shown(host, bot, 'owner', target.sessionId)
      }
      // The durable person, not the mail fallback: a removed share must not launder its chat.
      if (deps.workPersonOf && deps.workPersonOf(bot, target.sessionId) !== 'owner') {
        throw new InvalidArgumentError('That chat is another person’s chat.')
      }
      const targetRecord = host.deps.store.getConversation(target.sessionId)
      if (!targetRecord || targetRecord.provider !== bot.agent) {
        throw new InvalidArgumentError(
          `That chat runs ${targetRecord?.provider ?? 'another agent'}; only a ${bot.agent} chat can be this bot’s Home Chat.`
        )
      }
      const refusal = adoptionRefusal(host, bot, 'owner', home, target.sessionId, deps)
      if (refusal !== null) {
        throw new InvalidArgumentError(adoptionRefusalMessage(refusal))
      }
      // Hold the target's chat key through the switch as well: a send into it must not race the save.
      const key = sessionLockKey(botId, rootOf(target.sessionId))
      const saved = await runKeyedSerializedOperation(queues, key, () =>
        adopt(host, bot, 'owner', home, target.sessionId)
      )
      if (!saved) {
        const current = deps.bots.list().find((entry) => entry.id === bot.id)?.chatSessionId
        if (current && current !== home && current !== target.sessionId) {
          throw new InvalidArgumentError(
            'That chat moved before it could be the Home Chat; a new Home Chat was started.'
          )
        }
        throw new InvalidArgumentError(adoptionRefusalMessage('not-eligible'))
      }
      // adopt reads the target before closing the old Home; the close awaits. Recheck the target it
      // actually saved, and give the bot a Home again if the target moved or stopped meanwhile.
      const still = resolveTarget(saved, target.sessionId)
      const live = still ? host.deps.store.getConversation(still.sessionId) : null
      if (
        !still ||
        !live ||
        still.sessionId !== target.sessionId ||
        live.provider !== saved.agent
      ) {
        await replace(host, saved, 'owner')
        throw new InvalidArgumentError(
          'That chat moved before it could be the Home Chat; a new Home Chat was started.'
        )
      }
      return target.sessionId
    })

  const adoptContinuedHome = (botId: string, of: BotHomeOf, replaced: string, next: string) =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) => {
      const key = sessionLockKey(botId, botHomeRootOf(host)(replaced))
      const saved = await runKeyedSerializedOperation(queues, key, () =>
        adopt(host, bot, of, replaced, next)
      )
      if (saved) {
        await shown(host, saved, of, next)
      }
      return saved !== null
    })

  /** Holds `key` through admission only: the agent's start and the dispatch settle after it, so
   *  opening the Home, or the next send, never waits on a starting agent. */
  const deliverUnderLock = (
    key: string,
    botId: string,
    work: (host: BotChatHost, bot: Bot, admitting: StructuredAgentTurnHost) => Promise<Delivered>
  ): Promise<Delivered> => {
    let delivered: Promise<Delivered> | undefined
    return underLock(key, botId, async (host, bot) => {
      let admitted = (): void => {}
      const admission = new Promise<void>((resolve) => (admitted = resolve))
      const admitting: StructuredAgentTurnHost = {
        send: (...args) => host.send(...args).finally(admitted),
        waitForSendSettlement: (...args) => host.waitForSendSettlement(...args)
      }
      delivered = work(host, bot, admitting)
      await Promise.race([admission, delivered])
    }).then(() => delivered!)
  }

  /** Held through admission, so a reset cannot retire the Home between choosing and sending. Queues
   *  behind a running turn. `from` is absent for a person; `bot-created` is Orca's own first turn;
   *  `card-answer` is an owner's click on a card, which the chat draws as nothing; `took-over` is
   *  Orca's turn handing the bot a workspace.
   *  Returns the Chat it went to, and the fingerprint of the body it sent, which a queued card keeps
   *  until it is edited. */
  const send = (
    botId: string,
    of: BotHomeOf,
    text: string,
    from?: BotChatSender,
    run?: BotRunFields
  ): Promise<Delivered> =>
    deliverUnderLock(homeLockKey(botId, of), botId, async (host, bot, admitting) =>
      deliver(host, admitting, botId, await open(host, bot, of), text, from, run)
    )

  /** As `sendToChat`, into another of the bot's chats the caller already checked takes mail. */
  const sendToSession = async (
    botId: string,
    sessionId: string,
    text: string,
    run?: BotRunFields,
    from?: BotChatSender
  ): Promise<Delivered> => {
    const root = botHomeRootOf(await deps.host())(sessionId)
    return deliverUnderLock(sessionLockKey(botId, root), botId, async (host, _bot, admitting) =>
      deliver(host, admitting, botId, sessionId, text, from, run)
    )
  }

  /** An owner's card answer into `sessionId`, or into the Chat; `sending` runs as the host's send starts. */
  const sendCardAnswer = async (
    botId: string,
    sessionId: string | undefined,
    text: string,
    sending: () => void
  ): Promise<Delivered> => {
    const lock = sessionId
      ? sessionLockKey(botId, botHomeRootOf(await deps.host())(sessionId))
      : homeLockKey(botId, 'owner')
    return deliverUnderLock(lock, botId, async (host, bot, admitting) => {
      const send: StructuredAgentTurnHost['send'] = (...args) => {
        sending()
        return admitting.send(...args)
      }
      const chat = sessionId ?? (await open(host, bot, 'owner'))
      return deliver(host, { ...admitting, send }, botId, chat, text, 'card-answer')
    })
  }

  return {
    ensure,
    reset,
    promote,
    adoptContinuedHome,
    withChat,
    sendToChat: send,
    sendToSession,
    sendCardAnswer
  }
}

export { startBotSession } from './bot-chat-runtime'

export function runtimeBotChats(runtime: OrcaRuntimeService) {
  return botChatSessions({
    bots: runtime.bots,
    host: () => requireStructuredHost(runtime),
    createChat: async (bot, sessionId, of) => {
      await startBotSession(runtime, bot, {
        sessionId,
        actsFor: { actsFor: botHomeActsFor(bot, of) }
      })
    },
    showTab: (bot, sessionId) => showBotSessionTab(runtime, bot, sessionId),
    isTabActive: (bot, sessionId) =>
      runtime.isActiveStructuredAgentSessionTab(
        folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId
      ),
    activateTab: async (bot, sessionId) => {
      await showBotSessionTab(runtime, bot, sessionId, { activate: true })
      runtime.focusLaunchedChatInHostWindow(folderWorkspaceKey(bot.folderWorkspaceId), sessionId, {
        inPlace: true
      })
    },
    syncVisibleTab: (host, bot, sessionId) =>
      syncBotSessionTabSnapshot(runtime, host, bot, sessionId),
    closeChat: (sessionId) => closeReplacedBotChat(runtime, sessionId),
    handOverRuns: (bot, of, replaced, next) =>
      handOverReplacedBotChatRuns(runtime, bot, replaced, next, of),
    dropUnreadMail: (bot, replaced, why) => dropReplacedChatMail(runtime, bot.id, replaced, why),
    isThreadLinked: (sessionId) => isBotSessionThreadLinked(runtime, sessionId),
    homeOfChat: (bot, sessionId) => botHomeOfChat(runtime, bot, sessionId),
    workPersonOf: (bot, sessionId) => botWorkPersonOfChat(runtime, bot, sessionId)
  })
}
