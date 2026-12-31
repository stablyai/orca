// An agent's sessions are native chats in its home folder; each person it works with has one ongoing
// Home Chat: the owner's, shared with its direct messages, and one per teammate it is shared with.
import { opensHostTab } from '../../../shared/bots/access/bot-acts-for'
import { actsForTabPerson } from '../team-share/teammate-rules'
import type { BotSessionStart } from './bot-session-start'
import { randomUUID } from 'node:crypto'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { resolveBotPermissionMode } from '../bot-permission-mode'
import type { Bot } from '../../../shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { botHomeRootOf, type BotHomeHost } from '../workspaces/bot-home-chat-name'
import { botHomeOfChat } from '../access/bot-conversation-acts-for'
import { botHome, botHomeActsFor, botHomeKey, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { botHomeLifecycle, type BotHomeHandover } from '../workspaces/bot-home-lifecycle'
import { botHomePlace } from '../workspaces/bot-home-place'
import type { ChatStatusLineHost } from './bot-chat-status-line'
import { botStructuredHost, requireStructuredHost } from '../hosts/bot-structured-host'
export { requireStructuredHost } from '../hosts/bot-structured-host'
import {
  botMessageBody,
  deliver,
  type BotChatSender,
  type BotRunFields,
  type Delivered
} from './bot-chat-delivery'
export { botMessageBody, type BotChatSender, type BotRunFields } from './bot-chat-delivery'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { StructuredAgentTurnHost } from '../../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { createStructuredAgentSessionForWorktreeLazily } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create-lazy'
import { createBackgroundStructuredAgentSession } from '../../runtime/rpc/methods/structured-agent-session-create-background'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { StructuredAgentSessionCloseOutcome } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { BotController } from '../core/bot-controller'
import {
  botWorkspaceSelector,
  closeReplacedBotChat,
  dropReplacedChatMail,
  handOverReplacedBotChatRuns,
  isBotSessionThreadLinked
} from './bot-chat-replacement'
export { botOnAgent, botWorkspaceSelector, closeBotSession } from './bot-chat-replacement'
import type { QueuedCarryHost } from './bot-chat-queued-carry'
import { botStartOptions } from './bot-start-options'
import { BotSessionRefusedError } from './bot-session-refused-error'
import {
  showBotSessionTab,
  syncBotSessionTabSnapshot,
  type BotSessionTabHost
} from './bot-session-tab-show'
import { supportedStructuredSeedOptions } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

export type BotChatHost = StructuredAgentTurnHost &
  BotHomeHost &
  QueuedCarryHost &
  BotSessionTabHost &
  ChatStatusLineHost

export type BotChatDependencies = BotHomeHandover & {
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
  /** Ends the mail a replaced Chat never read; its senders hear the bot started a new Chat. */
  dropUnreadMail: (bot: Bot, replacedSessionId: string | null) => Promise<void>
  /** True when the chat is linked to an external conversation thread. */
  isThreadLinked?: (sessionId: string) => boolean
  /** Whose Home the chat acts for, so a teammate's side chat never becomes the owner's Home. */
  homeOfChat?: (bot: Bot, sessionId: string) => BotHomeOf
}

// One change per Home at a time, so two first messages cannot each create one; two people's Homes
// never wait on each other. Sends into a named chat hold that chat's key, which a reset of it also takes.
const queues = new Map<string, Promise<void>>()
const homeLockKey = (botId: string, of: BotHomeOf) => `${botId}:${botHomeKey(of)}`
const sessionLockKey = (botId: string, root: string) => `${botId}:session:${root}`

export function botChatSessions(deps: BotChatDependencies) {
  const requireBot = (botId: string): Bot => {
    const bot = deps.bots.list().find((entry) => entry.id === botId)
    if (!bot || bot.deleting) {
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

  const adoptContinuedHome = (botId: string, of: BotHomeOf, replaced: string, next: string) =>
    underLock(homeLockKey(botId, of), botId, async (host, bot) => {
      const key = sessionLockKey(botId, botHomeRootOf(host)(replaced))
      const place = botHomePlace(deps, (saved, id) => shown(host, saved, of, id))
      const adoptHome = () => adopt(host, bot, of, replaced, next, place)
      const saved = await runKeyedSerializedOperation(queues, key, adoptHome)
      if (saved) {
        await place.show(saved, next)
      }
      return saved !== null
    })

  /** Releases `admitted` once a send is admitted; the agent's start and the dispatch settle after
   *  it. */
  const admittingTurnHost = (
    host: BotChatHost
  ): { admitting: StructuredAgentTurnHost; admitted: Promise<void> } => {
    let release = (): void => {}
    const admitted = new Promise<void>((resolve) => (release = resolve))
    return {
      admitted,
      admitting: {
        send: (...args) => host.send(...args).finally(release),
        waitForSendSettlement: (...args) => host.waitForSendSettlement(...args)
      }
    }
  }

  /** Holds `key` through admission only: the agent's start and the dispatch settle after it, so
   *  opening the Home, or the next send, never waits on a starting agent. */
  const deliverUnderLock = (
    key: string,
    botId: string,
    work: (host: BotChatHost, bot: Bot, admitting: StructuredAgentTurnHost) => Promise<Delivered>
  ): Promise<Delivered> => {
    let delivered: Promise<Delivered> | undefined
    return underLock(key, botId, async (host, bot) => {
      const { admitting, admitted } = admittingTurnHost(host)
      delivered = work(host, bot, admitting)
      await Promise.race([admitted, delivered])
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

  /** Starts a new Home for that person; the old conversation stops and leaves the tab bar but stays
   *  in history. Holds the retired Home's session key too, so a send into it can't race the close.
   *  `requestedBy`: the chat whose agent asked, when one did. With `firstMessage`, the new Home admits
   *  it as its first message, before carried cards and under this same lock, so a reset queued behind
   *  cannot take it and it dispatches first; its settlement is awaited outside the lock. `askedBy`
   *  keeps the resetting turn's askers on it, so a Member's first turn stays theirs. The host sends it
   *  because the asking chat's process stops with the retired Home. */
  const reset = async (
    botId: string,
    of: BotHomeOf,
    requestedBy?: string,
    firstMessage?: string,
    askedBy?: readonly BotRequestAsker[]
  ): Promise<string> => {
    let delivered: Promise<Delivered> | undefined
    const sessionId = await underLock(homeLockKey(botId, of), botId, async (host, bot) => {
      const retiring = botHome(bot, of)
      const key = sessionLockKey(botId, retiring ? botHomeRootOf(host)(retiring) : '')
      const place = botHomePlace(deps, (saved, id) => shown(host, saved, of, id))
      const replaceHome = () =>
        firstMessage === undefined
          ? replace(host, bot, of, requestedBy, place)
          : replace(host, bot, of, requestedBy, place, async (next) => {
              const { admitting, admitted } = admittingTurnHost(host)
              const sending = deliver(
                host,
                admitting,
                botId,
                next,
                firstMessage,
                undefined,
                undefined,
                askedBy
              )
              delivered = sending
              await Promise.race([admitted, sending.catch(() => undefined)])
            })
      return place.show(bot, await runKeyedSerializedOperation(queues, key, replaceHome))
    })
    if (delivered !== undefined) {
      const { outcome } = await delivered
      if (outcome.kind === 'refused') {
        throw new BotSessionRefusedError(requireBot(botId).agent, outcome.refusal)
      }
      if (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected') {
        throw new Error(
          outcome.submission.reason ?? 'The new Home Chat did not take its first message.'
        )
      }
    }
    return sessionId
  }

  return {
    ensure,
    reset,
    adoptContinuedHome,
    withChat,
    sendToChat: send,
    sendToSession,
    sendCardAnswer
  }
}

/** A new native chat in the bot's home, through native chat's own create, on the bot's agent (and its
 *  model, options and permission override, if any); the launch adds the preamble. With `message`, that message starts it,
 *  under the caller's id so its turn can be found. A `background` one (a thread's or a run's) gets no
 *  tab; it waits in the bot's Activity. Nor does one a teammate started (`opensHostTab`). */
export async function startBotSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  input: BotSessionStart
): Promise<string> {
  const sessionId = input.sessionId ?? randomUUID()
  if (input.actsFor) {
    const { botConversationActsFor } = runtime.parts.orchestration.getOrchestrationDb()
    botConversationActsFor.recordBotConversationActsFor(sessionId, input.actsFor)
  }
  const settings = () => runtime.parts.host.requireStore().getSettings()
  const permissionMode = resolveBotPermissionMode(settings(), bot)
  // A model the agent no longer lists still goes through: the agent's own failure names it, as for any chat.
  const saved = botStartOptions(settings, bot, input.background === true)
  const launch = supportedStructuredSeedOptions(bot.agent, saved)
  const dropped = Object.keys(saved).filter((key) => !(key in launch))
  if (dropped.length) {
    console.warn(
      `[bots] ${bot.agent} no longer offers ${dropped.join(', ')}; starting without them`
    )
  }
  const options = {
    ...launch,
    ...(permissionMode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode } : {})
  }
  const host = botStructuredHost(runtime, input.refuseDuringShutdown)
  // A chat the owner made in a teammate's workspace is listed there, as theirs are: no host tab.
  const opensTab =
    !input.background &&
    input.actsFor.listHolder === undefined &&
    opensHostTab(input.actsFor.actsFor)
  const create = opensTab
    ? createStructuredAgentSessionForWorktreeLazily
    : createBackgroundStructuredAgentSession
  const created = await create({
    runtime,
    ensureHost: host,
    caller: { callerKey: `bot:${bot.id}` },
    envelope: {
      sessionId,
      clientOperationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: botWorkspaceSelector(bot),
    agent: bot.agent,
    ...(opensTab && input.tabGroupId ? { tabPlacement: { groupId: input.tabGroupId } } : {}),
    // Whom it acts for names its tab's person; background work has none.
    person: input.background ? 'no-one' : actsForTabPerson(bot, input.actsFor.actsFor),
    // A picked model replaces the default selection, so a default effort for another model never rides along.
    // Background work always replaces it: the chat defaults hold the owner's last pick in any chat.
    ...(launch.model || input.background
      ? { optionsMode: 'replace-model-selection' as const }
      : {}),
    ...(Object.keys(options).length || input.background ? { options } : {}),
    ...(input.message
      ? {
          firstMessage: {
            clientMessageId: input.message.clientMessageId,
            body: botMessageBody(input.message.text, input.message.run)
          }
        }
      : {}),
    userConversationName: input.userConversationName,
    beforeFirstMessage: input.beforeFirstMessage,
    beforeDelivery: input.beforeDelivery,
    atRest: true,
    activate: false
  })
  // An at-rest chat whose tab was unconfirmed still exists, and showing it publishes the tab again;
  // a first message would stay undelivered, so that start fails.
  if (!created.ok && (input.message || !(await host()).deps.store.getConversation(sessionId))) {
    throw new BotSessionRefusedError(bot.agent, created.refusal)
  }
  return sessionId
}

export function runtimeBotChats(runtime: OrcaRuntimeService) {
  return botChatSessions({
    bots: runtime.parts.bots.records,
    host: () => requireStructuredHost(runtime),
    moveRunChat: (run, from, to) => runtime.parts.commands.automations.moveRunChat(run, from, to),
    createChat: async (bot, sessionId, of) => {
      await startBotSession(runtime, bot, {
        sessionId,
        actsFor: { actsFor: botHomeActsFor(bot, of) }
      })
    },
    showTab: (bot, sessionId) => showBotSessionTab(runtime.parts.chats, bot, sessionId),
    isTabActive: (bot, sessionId) =>
      runtime.parts.chats.isActiveStructuredAgentSessionTab(
        folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId
      ),
    activateTab: async (bot, sessionId) => {
      await showBotSessionTab(runtime.parts.chats, bot, sessionId, { activate: true })
      runtime.parts.chats.focusLaunchedChatInHostWindow(
        folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId,
        { inPlace: true }
      )
    },
    holdTabPlace: (sessionId) => runtime.parts.chats.holdChatTabPlace(sessionId),
    syncVisibleTab: (host, bot, sessionId) =>
      syncBotSessionTabSnapshot(runtime.parts, host, bot, sessionId),
    closeChat: (sessionId) => closeReplacedBotChat(runtime, sessionId),
    holdQuestions: (sessionId) => runtime.parts.bots.holdQuestionSession(sessionId),
    handOverRuns: (bot, of, replaced, next) =>
      handOverReplacedBotChatRuns(runtime, bot, replaced, next, of),
    dropUnreadMail: (bot, replaced) => dropReplacedChatMail(runtime, bot.id, replaced),
    isThreadLinked: (sessionId) => isBotSessionThreadLinked(runtime, sessionId),
    homeOfChat: (bot, sessionId) => botHomeOfChat(runtime, bot, sessionId)
  })
}
