// Whether Activity leaves a workspace's or bot's rows out, so the rail dot never lights for a hidden one.
import type { AppState } from '@/store/types'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { activityBotSourceKey, activitySourceKeys } from './activity-source-keys'
import { isActivitySourceHidden } from './activity-source-filter'

/** Null while nothing is hidden, so the dot's scan costs what it did. */
export function hiddenActivityWorkspaces(
  state: AppState,
  bots: readonly Bot[],
  hidden: readonly string[]
): ((worktreeId: string) => boolean) | null {
  if (hidden.length === 0) {
    return null
  }
  const keys = new Set(hidden)
  return (worktreeId) =>
    isActivitySourceHidden(activitySourceKeys(state, bots, { worktreeId }), keys)
}

export function isHiddenBot(hidden: readonly string[]): (bot: BotRef) => boolean {
  return (bot) => hidden.includes(activityBotSourceKey(bot))
}
