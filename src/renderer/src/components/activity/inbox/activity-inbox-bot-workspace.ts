// Whether an agent's workspace belongs to a bot: the bot's home folder, or a workspace nested under that home.
// The inbox draws such agents as the bot, and lists only what they need from you, never their finished turns:
// a bot works for others and on its own, so its "Done" is not news to you.
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { findBotByWorkspace, findBotForChatTab } from '@/components/bots/bot-workspace'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import {
  botOfFolders,
  selectFolderAncestors,
  selectFolderAncestorsByIdentity
} from '@/components/bots/use-worktree-bot'
import type { Bot } from '../../../../../shared/bot-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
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
    // On its host, as a chat tab's: a paired server's workspace never names a bot of another host with the
    // same id, and one without a host is the local bot's only once this app's records own it.
    findBotForChatTab(
      bots,
      workspace.id,
      workspace.hostId,
      hostlessChatsAreLocal(state, workspace.id)
    ) ?? botOfFolders(selectFolderAncestors(state, readRuntimeStatuses(), workspace), bots)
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

const botHomesKeys = new WeakMap<readonly Bot[], string>()

/** Primitive key of the bots' homes on their hosts: a relisting that keeps every home yields the same string. */
export function botHomesKey(bots: readonly Bot[]): string {
  let key = botHomesKeys.get(bots)
  if (key === undefined) {
    key = bots
      .map((bot) => `${bot.hostId}\u0000${folderWorkspaceKey(bot.folderWorkspaceId)}`)
      .sort()
      .join('\u0001')
    botHomesKeys.set(bots, key)
  }
  return key
}

let lastBotWorkspaceIds: {
  ancestors: ReadonlyMap<string, readonly FolderWorkspace[]>
  homes: string
  key: string
} | null = null

/** Stable primitive key of every workspace owned by `bots` (home folders and nested workspaces), so
 *  unrelated worktree updates produce the exact same string and never re-run the rail dot's pane scan.
 *  Memoized on the ancestry map and the bots' homes (all ownership reads), so neither unrelated store
 *  writes nor a relisting that only changes bot metadata rescans it. */
export function selectBotWorkspaceIdsKey(
  state: AppState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[]
): string {
  if (bots.length === 0) {
    return ''
  }
  const ancestorsByIdentity = selectFolderAncestorsByIdentity(state, statuses)
  const homes = botHomesKey(bots)
  const last = lastBotWorkspaceIds
  if (last && last.ancestors === ancestorsByIdentity && last.homes === homes) {
    return last.key
  }
  const nested: string[] = []
  for (const [identity, ancestors] of ancestorsByIdentity) {
    if (botOfFolders(ancestors, bots) !== null) {
      nested.push(identity)
    }
  }
  nested.sort()
  const key = `${homes}\u0002${nested.join('\u0001')}`
  lastBotWorkspaceIds = { ancestors: ancestorsByIdentity, homes, key }
  return key
}
