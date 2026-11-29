// What the Previous/Next workspace shortcut makes of the Bots list: which rows it steps through,
// which workspace each one opens, and how a step brings its row into view.
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

/** A bot's row in the list: its entry key, its home, and the computer it runs on. */
export type BotsCycleOwner = { entryKey: string; homeId: string; hostId: ExecutionHostId }

/** One row the shortcut steps through: a bot's home (`lineIdentity` null) or a worker line under it. */
export type BotsCycleRow<O extends BotsCycleOwner = BotsCycleOwner> = {
  owner: O
  lineIdentity: string | null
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

/** The workspace a worker line opens. Its host-qualified identity names its computer; a line that
 *  names none runs on its bot's, so it never falls back to this one for a paired server's bot. */
export function botLineWorkspace(
  lineIdentity: string,
  ownerHostId: ExecutionHostId
): { worktreeId: string; executionHostId: ExecutionHostId } {
  return {
    worktreeId: getWorktreeIdFromHostIdentity(lineIdentity),
    executionHostId: getExecutionHostIdFromWorktreeHostIdentity(lineIdentity) ?? ownerHostId
  }
}

/** Each bot's home, then the worker lines listed under it (`linesOf`, in screen order). */
export function planBotsCycleRows<O extends BotsCycleOwner>(
  owners: readonly O[],
  linesOf: (entryKey: string) => readonly string[]
): BotsCycleRow<O>[] {
  const rows: BotsCycleRow<O>[] = []
  for (const owner of owners) {
    rows.push({
      owner,
      lineIdentity: null,
      worktreeId: folderWorkspaceKey(owner.homeId),
      executionHostId: owner.hostId
    })
    for (const lineIdentity of linesOf(owner.entryKey)) {
      rows.push({
        owner,
        lineIdentity,
        ...botLineWorkspace(lineIdentity, owner.hostId)
      })
    }
  }
  return rows
}

/** How a step brings its row into view. A mounted row scrolls straight to itself: jumping to its
 *  entry first would throw a visible row's list around. Only a row the virtual list hasn't
 *  mounted needs the jump, and only a list that can seek can make it. */
export function botRowRevealPlan(row: {
  mounted: boolean
  canSeek: boolean
}): 'reveal' | 'jump-then-reveal' | 'none' {
  if (row.mounted) {
    return 'reveal'
  }
  return row.canSeek ? 'jump-then-reveal' : 'none'
}
