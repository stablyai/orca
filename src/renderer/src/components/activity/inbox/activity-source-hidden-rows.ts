// Whether Activity leaves a workspace's or bot's rows out, so the rail dot never lights for a hidden one.
import type { AppState } from '@/store/types'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import { activityRowWorkspace } from './activity-inbox-bot-workspace'
import { activityBotSourceKey, activitySourceKeys } from './activity-source-keys'
import {
  activitySessionKey,
  currentActivitySourceKeys,
  requestActivitySessionRoots
} from './activity-session-roots'

/** Null while nothing is hidden, so the dot's scan costs what it did. */
export function hiddenActivityRows(
  state: AppState,
  bots: readonly Bot[],
  hidden: readonly string[]
): ((worktreeId: string, paneKey: string) => boolean) | null {
  if (hidden.length === 0) {
    return null
  }
  const keys = new Set(currentActivitySourceKeys(hidden))
  return (worktreeId, paneKey) => {
    const workspace = rowWorkspace(state, worktreeId, paneKey)
    return activitySourceKeys(state, bots, {
      worktreeId,
      hostId: workspace?.hostId,
      runtimeOwnerEnvironmentId: workspace?.runtimeOwnerEnvironmentId,
      session: activitySessionKey(paneKey)
    }).path.some((key) => keys.has(key))
  }
}

/** The workspace the list shows the row in; a pane with no status row has only its id to go by. */
function rowWorkspace(state: AppState, worktreeId: string, paneKey: string) {
  const entry = state.agentStatusByPaneKey.get(paneKey)
  return entry
    ? activityRowWorkspace(state, worktreeId, entry)
    : state.getKnownWorktreeById(worktreeId)
}

/** Asks for the roots of the open chats, so a session hidden before a /clear stays quiet. */
export function requestHiddenChatRoots(state: AppState, hidden: readonly string[]): void {
  if (!hidden.some((key) => key.startsWith('session:'))) {
    return
  }
  const { projection } = state.agentStatusByPaneKey
  requestActivitySessionRoots(
    Array.from(state.agentStatusByPaneKey.entries()).flatMap(([paneKey]) => {
      const sessionId = chatPaneKeySessionId(paneKey)
      const worktreeId = sessionId ? projection.rowWorktree(paneKey) : null
      return sessionId && worktreeId
        ? [
            {
              sessionId,
              hostId: rowWorkspace(state, worktreeId, paneKey)?.hostId ?? LOCAL_EXECUTION_HOST_ID
            }
          ]
        : []
    })
  )
}

export function isHiddenBot(hidden: readonly string[]): (bot: BotRef) => boolean {
  return (bot) => hidden.includes(activityBotSourceKey(bot))
}
