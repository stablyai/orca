import {
  finishHomeHandoff,
  homeHandoff,
  resumeHomeHandoff,
  requireHomeHandoffComplete
} from './bot-home-replacement-finalization'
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
import type { BotChatDependencies, BotChatHost } from '../chats/bot-chat-session'
import { botHomeRootOf } from './bot-home-chat-name'
import type { BotHomePlace, BotHomePlaceHost } from './bot-home-place'
import { markChatClosingOnItsOwnTurn } from '../runs/bot-run-chat-own-close'
import { writeInChatThrough } from '../chats/bot-chat-status-line'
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
    requestedBy?: string,
    place?: BotHomePlace
  ) => {
    // A removed or declined teammate never gets a chat made for them.
    if (!botHomeOpenable(bot, of)) {
      throw new Error('bot_not_shared')
    }
    const replaced = botHome(bot, of)
    const hadOld = Boolean(replaced && host.deps.store.getConversation(replaced))
    // Read before the close, which makes another tab its workspace's active one.
    const wasActive =
      hadOld && replaced !== null && of === 'owner' && deps.isTabActive?.(bot, replaced) === true
    // The Home's own turn asked (`orca bot new-chat`), so the close cuts that turn as it asked.
    const ownTurn = hadOld && replaced !== null && replaced === requestedBy
    const releaseQuestions = replaced ? deps.holdQuestions?.(replaced) : undefined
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
      const sessionId = randomUUID()
      let saved: Bot
      let handoff: NonNullable<ReturnType<typeof homeHandoff>>
      try {
        await deps.createChat(bot, sessionId, of)
        const record = host.deps.store.getConversation(sessionId)
        handoff = {
          replaced,
          sessionId,
          stage: 0,
          context: record?.providerContextBoundary?.operationId ?? null
        }
        saved = await deps.bots.setHome(bot.id, of, {
          sessionId,
          handoff,
          agent: bot.agent,
          followedMode: followedModeOf(host.deps.store.getConversation(sessionId)?.permissionMode)
        })
      } catch (error) {
        if (hadOld && replaced && of === 'owner') {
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
      await place?.show(saved, sessionId).catch(() => undefined)
      return await finishHomeHandoff(deps, host, saved, of, handoff)
    } finally {
      releaseQuestions?.()
    }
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
    const pending = homeHandoff(bot, of)
    if (pending?.replacedRoot === replacedRoot && pending.sessionId === nextSessionId) {
      const outcome = await resumeHomeHandoff(deps, host, bot, of, pending)
      if (outcome.finalizationPending) {
        throw new Error('bot_home_finalization_pending')
      }
      return bot
    }
    requireHomeHandoffComplete(bot, of)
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
    const releaseQuestions = oldSessionId ? deps.holdQuestions?.(oldSessionId) : undefined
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
      const handoff = {
        replaced: oldSessionId,
        sessionId: nextSessionId,
        replacedRoot,
        stage: 0,
        context: nextRecord.providerContextBoundary?.operationId ?? null
      }
      let saved: Bot
      try {
        saved = await deps.bots.setHome(
          bot.id,
          of,
          {
            sessionId: nextSessionId,
            handoff,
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
      const outcome = await finishHomeHandoff(deps, host, saved, of, handoff)
      if (outcome.finalizationPending) {
        throw new Error('bot_home_finalization_pending')
      }
      return saved
    } finally {
      releaseQuestions?.()
    }
  }

  /** Existing Home Chats stay open across bot default changes; only a missing record replaces. */
  const open = (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> | string => {
    const home = botHome(bot, of)
    const record = home ? host.deps.store.getConversation(home) : null
    if (!record) {
      return replace(host, bot, of).then(({ sessionId }) => sessionId)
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
