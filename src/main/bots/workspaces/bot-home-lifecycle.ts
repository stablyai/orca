// A person's Home Chat over its life: opened as it is while it belongs to the agent, else replaced by a
// new one that takes over its queued messages and its Home name.
import { randomUUID } from 'node:crypto'
import { isBotAgent, type Bot } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import {
  botHome,
  botHomeKey,
  botHomeOpenable,
  botHomes,
  botHomeAgent,
  type BotHomeOf
} from '../../../shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { isAgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { BotHomeSave } from '../core/bot-controller-store'
import type { MoveRunChat } from '../../automations/run-history/run-writer'
import { carryQueuedMessages } from '../chats/bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from '../chats/bot-chat-session'
import { botHomeRootOf, nameNewHome } from './bot-home-chat-name'
import type { BotHomePlace, BotHomePlaceHost } from './bot-home-place'
import { markChatClosingOnItsOwnTurn } from '../runs/bot-run-chat-own-close'
import {
  writeInChatThrough,
  writePreviousHomeLink,
  type HomeRotation
} from '../chats/bot-chat-status-line'
import { agentSessionHostStatusBody } from '../../../shared/agent-session/view/agent-session-host-status-rows'
import { CONTINUED_IN_NEW_HOME_ROW_PREFIX } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'

function followedModeOf(mode: string | undefined): BotHomeSave['followedMode'] {
  return mode === 'picked' || isAgentChatPermissionChoice(mode) ? mode : undefined
}

/** A continuation keeps following only if the Home it replaces did; on another agent it starts on
 *  that agent's default, so a followed Home follows from its own mode. */
function continuedFollow(
  replaced: BotHomeSave['followedMode'],
  next: { permissionMode?: string },
  nextAgent: string | undefined
): BotHomeSave['followedMode'] {
  return followedModeOf(
    replaced !== undefined && (replaced === 'picked' || !nextAgent) ? replaced : next.permissionMode
  )
}

/** What a replaced Home Chat's place and Runs need to follow it to the new one. */
export type BotHomeHandover = BotHomePlaceHost & {
  /** Hands active Runs and chat-bound waits from a replaced Home Chat to its replacement. */
  handOverRuns?: (
    bot: Bot,
    of: BotHomeOf,
    replacedSessionId: string | null,
    nextSessionId: string
  ) => Promise<void>
  /** Holds unanswered-question notices for a chat while replacement hands its Runs over. */
  holdQuestions?: (sessionId: string) => () => void
  moveRunChat: MoveRunChat
}

export function botHomeLifecycle(
  deps: Pick<
    BotChatDependencies,
    | 'bots'
    | 'createChat'
    | 'showTab'
    | 'isTabActive'
    | 'activateTab'
    | 'closeChat'
    | 'dropUnreadMail'
    | 'isThreadLinked'
    | 'homeOfChat'
  > &
    BotHomeHandover
) {
  /** Retired first, so a failure restores the old tab and leaves the agent pointing at its old Home.
   *  `requestedBy`: the chat whose agent asked, when one did. */
  const replace = async (
    host: BotChatHost,
    bot: Bot,
    of: BotHomeOf,
    options: { requestedBy?: string; place?: BotHomePlace; rotation?: HomeRotation } = {}
  ): Promise<string> => {
    const { requestedBy, place, rotation } = options
    // A removed or declined teammate never gets a chat made for them.
    if (!botHomeOpenable(bot, of)) {
      throw new Error('bot_not_shared')
    }
    const replaced = rotation?.sourceSessionId ?? botHome(bot, of)
    const wasVisible = Boolean(rotation && replaced && host.tabs.isSessionTabVisible(replaced))
    const hadOld = Boolean(replaced && host.deps.store.getConversation(replaced))
    // Read before the close, which makes another tab its workspace's active one.
    const wasActive =
      hadOld && replaced !== null && of === 'owner' && deps.isTabActive?.(bot, replaced) === true
    // The Home's own turn asked (`orca bot new-chat`), so the close cuts that turn as it asked.
    const ownTurn = hadOld && replaced !== null && replaced === requestedBy
    const releaseQuestions =
      replaced !== null ? (deps.holdQuestions?.(replaced) ?? (() => {})) : () => {}
    const sessionId = randomUUID()
    let saved: Bot
    try {
      if (hadOld && replaced) {
        place?.hold(replaced)
        const unmark = ownTurn ? markChatClosingOnItsOwnTurn(replaced) : () => {}
        const closed = await deps.closeChat(replaced).catch((error: unknown) => {
          unmark()
          throw error
        })
        if (!closed.stopped) {
          unmark()
          throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
        }
      }
      try {
        await deps.createChat(bot, sessionId, of)
        // Saved before anything else can fail, so the agent never loses a Home it made.
        saved = await deps.bots.setHome(bot.id, of, {
          sessionId,
          agent: bot.agent,
          ...(rotation ? { automaticRotation: true } : {}),
          followedMode: followedModeOf(host.deps.store.getConversation(sessionId)?.permissionMode)
        })
      } catch (error) {
        if (hadOld && replaced && of === 'owner' && (!rotation || wasVisible)) {
          const restore = wasActive && deps.activateTab ? deps.activateTab : deps.showTab
          await restore(bot, replaced).catch(() => undefined)
          await place?.show(bot, replaced).catch(() => undefined)
        }
        throw error
      }
      if (ownTurn) {
        await writeInChatThrough(
          host,
          replaced,
          agentSessionHostStatusBody('continued-in-new-home'),
          CONTINUED_IN_NEW_HOME_ROW_PREFIX
        )
      }
      if (wasActive) {
        await deps
          .activateTab?.(saved, sessionId)
          .catch((error: unknown) =>
            console.warn('[bots] the new Home tab was not brought to the front:', error)
          )
      }
      // Before the handover, which can take a while; the caller shows it again if this fails.
      await place?.show(saved, sessionId).catch(() => undefined)
      if (rotation) {
        await writePreviousHomeLink(host, sessionId, rotation, saved.homeRotationCount)
      }
      await deps.handOverRuns?.(saved, of, replaced, sessionId)
    } finally {
      releaseQuestions()
    }
    await carryQueuedMessages(host, replaced, sessionId, deps.moveRunChat)
    await deps.dropUnreadMail(bot, replaced)
    await nameNewHome(host, saved, of, sessionId, replaced, !!rotation)
    if (wasVisible) {
      await deps
        .showTab(saved, sessionId)
        .catch((error: unknown) => console.warn('[bots] new Home tab publication failed:', error))
    }
    return sessionId
  }

  // Tracks post-commit finalization so a retry can finish naming/handoff if it failed after setHome.
  const pendingAdoptions = new Map<
    string,
    { replacedRoot: string; oldSessionId: string; nextSessionId: string }
  >()

  const finalizeAdoptedHome = async (
    host: BotChatHost,
    saved: Bot,
    of: BotHomeOf,
    replacedRoot: string,
    oldSessionId: string,
    nextSessionId: string
  ): Promise<void> => {
    const key = `${saved.id}:${botHomeKey(of)}`
    pendingAdoptions.set(key, { replacedRoot, oldSessionId, nextSessionId })
    await deps.handOverRuns?.(saved, of, oldSessionId, nextSessionId)
    await carryQueuedMessages(host, oldSessionId, nextSessionId, deps.moveRunChat)
    await deps.dropUnreadMail(saved, replacedRoot)
    if (oldSessionId !== replacedRoot) {
      await deps.dropUnreadMail(saved, oldSessionId)
    }
    await nameNewHome(host, saved, of, nextSessionId, oldSessionId)
    pendingAdoptions.delete(key)
  }

  /** Adopts an existing continuation chat in the bot's home folder as the new Home, retiring the
   *  stopped Home it replaced so mail and runs route to the continuation. */
  const adopt = async (
    host: BotChatHost,
    bot: Bot,
    of: BotHomeOf,
    replacedSessionId: string,
    nextSessionId: string,
    place?: BotHomePlace
  ): Promise<Bot | null> => {
    if (!botHomeOpenable(bot, of) || nextSessionId === replacedSessionId) {
      return null
    }
    const rootOf = botHomeRootOf(host)
    const currentHome = botHome(bot, of)
    const replacedRoot = rootOf(replacedSessionId)
    const nextRoot = rootOf(nextSessionId)
    const pendingKey = `${bot.id}:${botHomeKey(of)}`
    const pending = pendingAdoptions.get(pendingKey)
    if (
      currentHome === nextSessionId &&
      pending &&
      pending.nextSessionId === nextSessionId &&
      pending.replacedRoot === replacedRoot
    ) {
      const releasePending = deps.holdQuestions?.(pending.oldSessionId) ?? (() => {})
      try {
        await finalizeAdoptedHome(host, bot, of, replacedRoot, pending.oldSessionId, nextSessionId)
      } finally {
        releasePending()
      }
      return bot
    }
    if (!currentHome || rootOf(currentHome) !== replacedRoot || nextRoot === replacedRoot) {
      return null
    }
    const existingHomeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
    if (
      existingHomeRoots.has(nextRoot) ||
      isBotGroupMemberSession(nextSessionId) ||
      isBotGroupMemberSession(nextRoot) ||
      deps.isThreadLinked?.(nextSessionId) === true ||
      (nextRoot !== nextSessionId && deps.isThreadLinked?.(nextRoot) === true) ||
      (deps.homeOfChat && botHomeKey(deps.homeOfChat(bot, nextSessionId)) !== botHomeKey(of))
    ) {
      return null
    }
    const nextRecord = host.deps.store.getConversation(nextSessionId)
    if (
      !nextRecord ||
      host.deps.store.isSessionUnreadable?.(nextSessionId) ||
      host.deps.store.isSessionInBackground?.(nextSessionId) ||
      !host.tabs.isSessionTabVisible(nextSessionId) ||
      !botOfHomeWorkspace([bot], nextRecord.location.workspaceId)
    ) {
      return null
    }
    if (of === 'owner' ? !isBotAgent(nextRecord.provider) : nextRecord.provider !== bot.agent) {
      return null
    }
    const oldSessionId =
      currentHome !== replacedSessionId &&
      !host.tabs.isSessionTabVisible(replacedSessionId) &&
      host.tabs.isSessionTabVisible(currentHome)
        ? currentHome
        : host.deps.store.getConversation(replacedSessionId)
          ? replacedSessionId
          : currentHome
    const hadOld = Boolean(host.deps.store.getConversation(oldSessionId))
    const wasActive = hadOld && of === 'owner' && deps.isTabActive?.(bot, oldSessionId) === true
    const releaseQuestions = deps.holdQuestions?.(oldSessionId) ?? (() => {})
    let saved: Bot
    try {
      if (hadOld) {
        place?.hold(oldSessionId)
        const closed = await deps.closeChat(oldSessionId)
        if (!closed.stopped) {
          throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
        }
      }
      const nextAgent =
        of === 'owner' && isBotAgent(nextRecord.provider) && nextRecord.provider !== bot.agent
          ? nextRecord.provider
          : undefined
      try {
        saved = await deps.bots.setHome(
          bot.id,
          of,
          {
            sessionId: nextSessionId,
            agent: nextAgent ?? bot.agent,
            followedMode: continuedFollow(
              bot.homePermissionFollowed?.[currentHome],
              nextRecord,
              nextAgent
            )
          },
          nextAgent
        )
      } catch (error) {
        if (hadOld && of === 'owner') {
          const restore = wasActive && deps.activateTab ? deps.activateTab : deps.showTab
          await restore(bot, oldSessionId).catch(() => undefined)
          await place?.show(bot, oldSessionId).catch(() => undefined)
        }
        throw error
      }
      if (wasActive) {
        await deps
          .activateTab?.(saved, nextSessionId)
          .catch((error: unknown) =>
            console.warn('[bots] the adopted Home tab was not brought to the front:', error)
          )
      }
      await place?.show(saved, nextSessionId).catch(() => undefined)
      await finalizeAdoptedHome(host, saved, of, replacedRoot, oldSessionId, nextSessionId)
    } finally {
      releaseQuestions()
    }
    return saved
  }

  /** Existing Home Chats stay open across bot default changes; only a missing record replaces. */
  const open = (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> | string => {
    const home = botHome(bot, of)
    const record = home ? host.deps.store.getConversation(home) : null
    if (!record) {
      return replace(host, bot, of)
    }
    if (botHomeAgent(bot, of) !== undefined) {
      return record.sessionId
    }
    const agent = isBotAgent(record.provider) ? record.provider : bot.agent
    return deps.bots.setHome(bot.id, of, { sessionId: record.sessionId, agent }).then(
      () => record.sessionId,
      (error: unknown) => {
        console.warn('[bots] the agent a Home Chat was kept for was not recorded:', error)
        return record.sessionId
      }
    )
  }

  return { replace, adopt, open }
}
