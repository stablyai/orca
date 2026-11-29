// An agent's sessions are native chats in its home folder; each person it works with has one ongoing
// Home Chat: the owner's, shared with its direct messages, and one per teammate it is shared with.
import type { Bot } from '../../shared/bot-types'
import { botHomeRootOf, type BotHomeHost } from './bot-home-chat-name'
import { botHome, botHomeActsFor, botHomeKey, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { botHomeLifecycle } from './bot-home-lifecycle'
export { BOT_CREATED_KICKOFF } from '../../shared/bot-created-kickoff'
import { requireStructuredHost } from './bot-structured-host'
export { requireStructuredHost } from './bot-structured-host'
import { deliver, type BotChatSender, type BotRunFields, type Delivered } from './bot-chat-delivery'
export { botMessageBody, type BotChatSender, type BotRunFields } from './bot-chat-delivery'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { StructuredAgentSessionCloseOutcome } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { BotController } from './bot-controller'
import { closeReplacedBotChat, dropReplacedChatMail } from './bot-chat-replacement'
import type { QueuedCarryHost } from './bot-chat-queued-carry'
import {
  showBotSessionTab,
  syncBotSessionTabSnapshot,
  type BotSessionTabHost
} from './bot-session-tab-show'
import {
  preflightBotSessionTarget,
  startBotSession,
  type BotSessionTarget
} from './bot-session-start'

export {
  botOnAgent,
  botWorkspaceSelector,
  closeBotSession,
  matchesBotSessionTarget,
  normalizeBotWorkingDirectory,
  preflightBotSessionTarget,
  startBotSession,
  validateBotSessionTarget,
  type BotSessionStart,
  type BotSessionTarget,
  type BotTargetValidationOptions
} from './bot-session-start'

export type BotChatHost = StructuredAgentTurnHost &
  BotHomeHost &
  QueuedCarryHost &
  BotSessionTabHost

export type BotChatDependencies = {
  bots: Pick<BotController, 'list' | 'setHome'>
  /** Installs the native-chat host on first use. */
  host: () => Promise<BotChatHost>
  /** Creates `sessionId` at rest, with its tab, in the agent's home (or `target`), acting for the Home's person; its
   *  first message starts it. */
  createChat: (
    bot: Bot,
    sessionId: string,
    of: BotHomeOf,
    target?: BotSessionTarget
  ) => Promise<void>
  /** Resolves and checks create-support for `target` before `reset` closes an existing Chat. */
  preflightTarget?: (bot: Bot, target?: BotSessionTarget) => Promise<unknown>
  /** Resolves a selector (including `path:...`) to its persisted `workspaceId` for target comparison. */
  resolveWorkspaceId?: (selector: string) => Promise<string | undefined>
  /** Resolves a selector to its persisted `workspaceId` and root path for foreign-Home checks. */
  resolveWorkspaceTarget?: (selector: string) => Promise<{ id: string; path?: string } | undefined>
  /** Shows the owner's Home tab again if it was closed. */
  showTab: (bot: Bot, sessionId: string) => Promise<void>
  /** Repairs a persisted-visible tab missing from the live snapshot without reloading durable visibility. */
  syncVisibleTab?: (host: BotChatHost, bot: Bot, sessionId: string) => boolean
  /** Stops the Chat and removes its tab; its history stays. A close that cannot be proven keeps the tab. */
  closeChat: (
    sessionId: string
  ) => Promise<Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>>
  /** Ends the mail a replaced Chat never read; its senders hear the bot started a new Chat. */
  dropUnreadMail: (bot: Bot, replacedSessionId: string | null) => Promise<void>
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

  const { replace, open } = botHomeLifecycle(deps)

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
  const ensure = (botId: string, of: BotHomeOf, target?: BotSessionTarget): Promise<string> =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) =>
      shown(host, bot, of, await open(host, bot, of, target))
    )

  /** Runs `work` on the Home as `ensure` gives it, holding its lock through it, so a reset cannot
   *  retire the Home between choosing it and mailing it. */
  const withChat = <T>(
    botId: string,
    of: BotHomeOf,
    work: (sessionId: string) => Promise<T> | T,
    target?: BotSessionTarget
  ): Promise<T> =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) =>
      work(await shown(host, bot, of, await open(host, bot, of, target)))
    )

  /** Starts a new Home for that person; the old conversation stops and leaves the tab bar but stays
   *  in history. Holds the retired Home's session key too, so a send into it can't race the close. */
  const reset = (botId: string, of: BotHomeOf, target?: BotSessionTarget): Promise<string> =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) => {
      const retiring = botHome(bot, of)
      const key = sessionLockKey(botId, retiring ? botHomeRootOf(host)(retiring) : '')
      const sessionId = await runKeyedSerializedOperation(queues, key, () =>
        replace(host, bot, of, target)
      )
      return shown(host, bot, of, sessionId)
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

  return { ensure, reset, withChat, sendToChat: send, sendToSession, sendCardAnswer }
}

export function runtimeBotChats(runtime: OrcaRuntimeService) {
  return botChatSessions({
    bots: runtime.bots,
    host: () => requireStructuredHost(runtime),
    preflightTarget: (bot, target) => preflightBotSessionTarget(runtime, bot, target),
    resolveWorkspaceId: async (selector) =>
      (await runtime.resolveRuntimeFileTarget(selector)).worktree.id,
    resolveWorkspaceTarget: async (selector) => {
      const { worktree } = await runtime.resolveRuntimeFileTarget(selector)
      return { id: worktree.id, path: worktree.path }
    },
    createChat: async (bot, sessionId, of, target) => {
      await startBotSession(runtime, bot, {
        ...target,
        sessionId,
        actsFor: { actsFor: botHomeActsFor(bot, of) }
      })
    },
    showTab: (bot, sessionId) => showBotSessionTab(runtime, bot, sessionId),
    syncVisibleTab: (host, bot, sessionId) =>
      syncBotSessionTabSnapshot(runtime, host, bot, sessionId),
    closeChat: (sessionId) => closeReplacedBotChat(runtime, sessionId),
    dropUnreadMail: (bot, replaced) => dropReplacedChatMail(runtime, bot.id, replaced)
  })
}
