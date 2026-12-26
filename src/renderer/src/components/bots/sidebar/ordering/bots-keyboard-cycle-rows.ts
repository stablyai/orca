// The Bots rows the Previous/Next workspace shortcut can step to and the homes they open.
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

/** A bot's row in the list: its entry key, its home, and the computer it runs on. */
export type BotsCycleOwner = { entryKey: string; homeId: string; hostId: ExecutionHostId }

/** One row the shortcut steps through: a bot's own row, which opens its home. */
export type BotsCycleRow<O extends BotsCycleOwner = BotsCycleOwner> = {
  owner: O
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

/** One stop per bot, in list order. The worker lines under a bot are not stops: they are reached
 *  by click and by arrow keys in the list, so a bot the virtual list hasn't mounted is never short. */
export function planBotsCycleRows<O extends BotsCycleOwner>(
  owners: readonly O[]
): BotsCycleRow<O>[] {
  return owners.map((owner) => ({
    owner,
    worktreeId: folderWorkspaceKey(owner.homeId),
    // A paired server's bot opens its home on that server, never on this computer.
    executionHostId: owner.hostId
  }))
}
