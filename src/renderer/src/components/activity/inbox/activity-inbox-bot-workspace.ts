// Whether an agent's workspace belongs to a bot: the bot's home folder, or a workspace nested under that home.
// The inbox draws such agents as the bot, and lists only what they need from you, never their finished turns:
// a bot works for others and on its own, so its "Done" is not news to you.
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { findBotByWorkspace } from '@/components/bots/workspaces/bot-workspace'
import {
  botOfFolders,
  selectFolderAncestors,
  selectFolderAncestorsByIdentity
} from '@/components/bots/workspaces/use-worktree-bot'
import type { Bot } from '../../../../../shared/bot-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

type WorkspaceRef = Pick<Worktree, 'id' | 'hostId'>

/** The bot owning `workspace`, or null; reads the store and runtime statuses as they are now. */
export function botOfWorkspace(
  state: AppState,
  bots: readonly Bot[],
  workspace: WorkspaceRef
): Bot | null {
  if (bots.length === 0) {
    return null
  }
  return (
    // On its host: a paired server's workspace never names a bot of another host with the same id.
    findBotByWorkspace(bots, workspace.id, workspace.hostId) ??
    botOfFolders(selectFolderAncestors(state, readRuntimeStatuses(), workspace), bots)
  )
}

/** The same, from the workspace id an agent's row is owned by (all the rail dot's scan has). */
export function isBotWorkspaceId(
  state: AppState,
  bots: readonly Bot[],
  worktreeId: string
): boolean {
  if (bots.length === 0) {
    return false
  }
  // A known workspace is checked on its host, as the list's row is; only an unknown id falls back to the bare id.
  const worktree = state.getKnownWorktreeById(worktreeId)
  return worktree !== undefined
    ? botOfWorkspace(state, bots, worktree) !== null
    : findBotByWorkspace(bots, worktreeId) !== null
}

/** Stable primitive key of every workspace owned by `bots` (home folders and nested workspaces), so
 *  unrelated worktree updates produce the exact same string and never re-run the rail dot's pane scan. */
export function selectBotWorkspaceIdsKey(
  state: AppState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[]
): string {
  if (bots.length === 0) {
    return ''
  }
  const keys: string[] = []
  for (const bot of bots) {
    keys.push(`${bot.hostId}\u0000${folderWorkspaceKey(bot.folderWorkspaceId)}`)
  }
  for (const [identity, ancestors] of selectFolderAncestorsByIdentity(state, statuses)) {
    if (botOfFolders(ancestors, bots) !== null) {
      keys.push(identity)
    }
  }
  keys.sort()
  return keys.join('\u0001')
}
