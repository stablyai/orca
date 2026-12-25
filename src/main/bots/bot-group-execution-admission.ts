import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { BotGroupMessage, BotGroupTurn } from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import {
  WORKSPACE_SESSION,
  claimWorkspaceOpening
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { workspaceExecution } from './bot-workspace-execution'
import { type requireStructuredHost, startBotSession } from './bot-chat-session'
import { requireGroupBots } from './bot-group-membership'
import { assertTurnActive } from './bot-group-stopped-turn'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotRunFields } from './bot-run-message-body'

// A send may already own the room queue. Only the creation of this conversation needs a lock.
const opening = new WeakMap<BotGroupRuntime, Map<string, Promise<void>>>()

export async function prepareGroupExecution(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  run: BotRunFields | undefined,
  isCurrent: () => boolean,
  host: Awaited<ReturnType<typeof requireStructuredHost>>
) {
  const bound = turn.sessionId.startsWith(WORKSPACE_SESSION)
  function verify() {
    if (!bound) {
      return
    }
    if (turn.sessionId.startsWith(`${WORKSPACE_SESSION}ro-`) !== !!message.workspaceRead) {
      throw new BotFailureError('groupWorkspaceReadOnly')
    }
    const original = groups.store.operationMessage(turn.operationId)
    if (
      !original ||
      original.id !== message.id ||
      !original.turns.some(
        (t) =>
          t.operationId === turn.operationId &&
          t.sessionId === turn.sessionId &&
          t.botId === turn.botId
      )
    ) {
      throw new Error('Cannot verify the original group request.')
    }
    const { route, identity } = workspaceExecution(groups.db, turn.sessionId)
    if (
      route.groupId !== message.groupId ||
      route.roomId !== (message.threadId ?? message.groupId) ||
      route.botId !== turn.botId ||
      identity.agent !== turn.agent
    ) {
      throw new Error('This turn does not belong to the original bot and workspace.')
    }
    assertTurnActive(groups, message, turn, run)
    const [bot] = requireGroupBots(groups, [turn.botId])
    if (
      !bot ||
      identity.workspaceId !== `folder:${bot.folderWorkspaceId}` ||
      bot.agent !== turn.agent
    ) {
      throw new Error('The bot identity changed.')
    }
    return bot
  }
  if (bound) {
    await (
      await import('./bot-group-workspace-host')
    ).verifyExecutionDirectory(groups, turn.sessionId)
    await openGroupExecution(groups, turn.sessionId, host, () => {
      const bot = verify()
      if (!bot || !isCurrent()) {
        throw new Error('Group execution stopped.')
      }
      return bot
    })
  }

  return verify
}

export async function openGroupExecution(
  groups: BotGroupRuntime,
  sessionId: string,
  host: Awaited<ReturnType<typeof requireStructuredHost>>,
  check: () => ReturnType<typeof requireGroupBots>[number]
) {
  const sessions = opening.get(groups) ?? new Map<string, Promise<void>>()
  opening.set(groups, sessions)
  await runKeyedSerializedOperation(sessions, sessionId, async () => {
    const bot = check()
    if (!host.deps.store.getConversation(sessionId)) {
      // The room stop writes its hold before it inspects reservations. Either that hold
      // wins and check refuses the old turn, or the host must now prove a real exit.
      groups.store.transaction(() => {
        claimWorkspaceOpening(groups.db, sessionId)
        check()
      })
      await startBotSession(groups.runtime, bot, {
        sessionId,
        background: true,
        refuseDuringShutdown: true
      })
    }
    check()
  })
}
