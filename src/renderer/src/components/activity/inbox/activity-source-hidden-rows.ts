import type { AppState } from '@/store/types'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { HostedOwnerMessage } from '@/lib/owner-messages/owner-messages'
import { activityRowWorkspace } from './activity-inbox-bot-workspace'
import { selectMessageWorkspaceHostId } from './activity-inbox-message-source'
import { ownerMessageOrigin } from './activity-source-filter'
import {
  activityBotSourceKey,
  activitySessionId,
  activitySourceKeyReader,
  activitySourceKeys
} from './activity-source-keys'

/** Null while nothing is hidden, so the dot's scan costs what it did. */
export function hiddenActivityRows(
  state: AppState,
  bots: readonly Bot[],
  hidden: readonly string[]
): ((worktreeId: string, paneKey: string) => boolean) | null {
  if (hidden.length === 0) {
    return null
  }
  const keys = new Set(hidden)
  const read = activitySourceKeyReader(state)
  return (worktreeId, paneKey) => {
    const entry = state.agentStatusByPaneKey.get(paneKey)
    const workspace = entry
      ? activityRowWorkspace(state, worktreeId, entry)
      : state.getKnownWorktreeById(worktreeId)
    return activitySourceKeys(state, bots, read, {
      worktreeId,
      hostId: workspace?.hostId,
      runtimeOwnerEnvironmentId: workspace?.runtimeOwnerEnvironmentId,
      session: activitySessionId(paneKey)
    }).path.some((key) => keys.has(key))
  }
}

export function shownOwnerMessage(
  state: AppState,
  bots: readonly Bot[],
  hidden: readonly string[]
): ((hosted: HostedOwnerMessage) => boolean) | null {
  if (hidden.length === 0) {
    return null
  }
  const keys = new Set(hidden)
  const read = activitySourceKeyReader(state)
  return (hosted) => {
    const origin = ownerMessageOrigin(
      hosted.message,
      selectMessageWorkspaceHostId(state, hosted, null)
    )
    return (
      !origin || !activitySourceKeys(state, bots, read, origin).path.some((key) => keys.has(key))
    )
  }
}

export function isHiddenBot(hidden: readonly string[]): (bot: BotRef) => boolean {
  const keys = new Set(hidden)
  return (bot) => keys.has(activityBotSourceKey(bot))
}
