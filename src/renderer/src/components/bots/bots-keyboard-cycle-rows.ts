// The Bots rows the Previous/Next workspace shortcut can step to and the homes they open.
import type { BotSidebarListRow } from '../../../../shared/bots/bot-sidebar-group-rows'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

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
  rows: readonly BotSidebarListRow<B, unknown, { id: string }>[]
): BotsCycleRow<B>[] {
  const stops: BotsCycleRow<B>[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.kind === 'group' && !row.open) {
      continue
    }
    for (const { id, bot, home } of row.kind === 'bot' ? [row] : row.members) {
      if (!seen.has(id)) {
        seen.add(id)
        stops.push({
          entryKey: id,
          bot,
          worktreeId: folderWorkspaceKey(home.id),
          executionHostId: bot.hostId
        })
      }
    }
  }
  return stops
}
