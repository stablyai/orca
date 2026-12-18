// The Bots rows the Previous/Next workspace shortcut can step to and the homes they open.
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export type BotsCycleListEntry<B> =
  | { kind: 'bot'; id: string; bot: B; home: { id: string } }
  | { kind: 'group' }

/** One row the shortcut steps through: a bot's own row, which opens its home. */
export type BotsCycleRow<B> = {
  entryKey: string
  bot: B
  worktreeId: string
  executionHostId: ExecutionHostId
}

/** The list's rows are on screen: unfolded with rows, mounted, and not covered by search results.
 *  An open search with no query leaves the list showing, so its rows still count. */
export function botsListIsCyclable(list: {
  shown: boolean
  mounted: boolean
  underSearchResults: boolean
}): boolean {
  return list.shown && list.mounted && !list.underSearchResults
}

/** One stop per visible bot, in list order, including rows the virtual list hasn't mounted yet. */
export function planBotsCycleRows<B extends { hostId: ExecutionHostId }>(
  entries: readonly BotsCycleListEntry<B>[]
): BotsCycleRow<B>[] {
  return entries.flatMap((entry) =>
    entry.kind === 'bot'
      ? [
          {
            entryKey: entry.id,
            bot: entry.bot,
            worktreeId: folderWorkspaceKey(entry.home.id),
            executionHostId: entry.bot.hostId
          }
        ]
      : []
  )
}
