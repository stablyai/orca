// Whether an agent's workspace belongs to a bot: the bot's home folder, or a workspace nested under that home.
// The inbox draws such agents as the bot, and lists only what they need from you, never their finished turns:
// a bot works for others and on its own, so its "Done" is not news to you.
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { findBotByWorkspace, findBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { selectFolderWorkspaceCopies } from '@/store/workspaces/catalog/folder-workspace-record-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  botOfFolders,
  selectFolderAncestors,
  selectFolderAncestorsByIdentity
} from '@/components/bots/workspaces/use-worktree-bot'
import type { Bot } from '../../../../../shared/bot-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import {
  activityTabHostsOf,
  resolveActivityExecutionHostId
} from '@/lib/workspace/activity/activity-tab-hosts'

type WorkspaceRef = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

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
    // On its host, as a chat tab's: without one it is the local bot's only once this app's records own it.
    findBotForChatTab(
      bots,
      workspace.id,
      workspace.hostId,
      hostlessChatsAreLocal(state, workspace.id)
    ) ?? botOfFolders(selectFolderAncestors(state, readRuntimeStatuses(), workspace), bots)
  )
}

/** Twin folder rows on two hosts: their shared id alone names neither. */
function homeHasTwin(state: AppState, bot: Bot): boolean {
  return selectFolderWorkspaceCopies(state, bot.folderWorkspaceId).length > 1
}

/** Whether `workspace` is a bot's, so its finished turns are not news to you. */
export function isBotWorkspace(
  state: AppState,
  bots: readonly Bot[],
  workspace: WorkspaceRef
): boolean {
  if (botOfWorkspace(state, bots, workspace) !== null) {
    return true
  }
  // Until a home loads nothing can prove its host, so its bare id keeps the bot's finished work quiet.
  const unproven = workspace.hostId ? null : findBotByWorkspace(bots, workspace.id)
  return unproven !== null && !homeHasTwin(state, unproven)
}

/** The workspace copy the list shows an agent's row in, so its host and bot are the list's. */
export function activityRowWorkspace(
  state: AppState,
  worktreeId: string,
  entry: AgentStatusEntry
): WorkspaceRef {
  const tab = state.agentStatusByPaneKey.projection.row(entry.paneKey)?.tab
  const tabs = state.unifiedTabsByWorktree[worktreeId]
  const hostId =
    tab &&
    resolveActivityExecutionHostId(tab.id, entry, tab.ptyId, tabs && activityTabHostsOf(tabs))
  return (
    state.getKnownWorktreeById(worktreeId, hostId) ??
    getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(worktreeId) ?? {
      id: worktreeId,
      hostId
    }
  )
}

/** The same for an agent's row. */
export function isBotAgentRow(
  state: AppState,
  bots: readonly Bot[],
  worktreeId: string,
  entry: AgentStatusEntry
): boolean {
  return (
    bots.length > 0 && isBotWorkspace(state, bots, activityRowWorkspace(state, worktreeId, entry))
  )
}

let lastBotWorkspaceIds: {
  bots: readonly Bot[]
  folders: readonly FolderWorkspace[]
  ancestors: ReadonlyMap<string, readonly FolderWorkspace[]>
  key: string
} | null = null

/** Stable primitive key of every workspace owned by `bots` (home folders, marked when twinned, and nested ones), so
 *  unrelated worktree updates produce the exact same string and never re-run the rail dot's pane scan. */
export function selectBotWorkspaceIdsKey(
  state: AppState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[]
): string {
  if (bots.length === 0) {
    return ''
  }
  const folders = selectFolderWorkspaces(state)
  const ancestorsByIdentity = selectFolderAncestorsByIdentity(state, statuses)
  const last = lastBotWorkspaceIds
  if (last?.bots === bots && last.folders === folders && last.ancestors === ancestorsByIdentity) {
    return last.key
  }
  const keys: string[] = []
  for (const bot of bots) {
    const twin = homeHasTwin(state, bot) ? '\u0000twin' : ''
    keys.push(`${bot.hostId}\u0000${folderWorkspaceKey(bot.folderWorkspaceId)}${twin}`)
  }
  for (const [identity, ancestors] of ancestorsByIdentity) {
    if (botOfFolders(ancestors, bots) !== null) {
      keys.push(identity)
    }
  }
  keys.sort()
  const key = keys.join('\u0001')
  lastBotWorkspaceIds = { bots, folders, ancestors: ancestorsByIdentity, key }
  return key
}
