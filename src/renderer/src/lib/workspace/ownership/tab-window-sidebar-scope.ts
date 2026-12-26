import type { BotHostDown } from '@/lib/bot-host-views'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import {
  resolveWorkspaceAgent,
  workspaceMayHaveAgent
} from '../../../../../shared/bots/work/workspace-agent-resolution'
import {
  LOCAL_EXECUTION_HOST_ID,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type {
  BotWindowClaim,
  WindowWorkspaceRef
} from '../../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../../../../shared/worktree/types'

export type RememberedTabWindowSource =
  | { readonly kind: 'bot'; readonly name: string }
  | { readonly kind: 'workspace'; readonly name: string }

export type TabWindowSidebarScope =
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'bot'
      readonly claim: BotWindowClaim
      readonly name: string | null
    }
  | {
      readonly kind: 'workspace'
      readonly name: string | null
    }
  | { readonly kind: 'floating' }
  | {
      readonly kind: 'unavailable'
      readonly reason:
        | 'bot-deleted'
        | 'bot-unavailable'
        | 'workspace-archived'
        | 'workspace-deleted'
      readonly label: string | null
    }

export type ResolveTabWindowSidebarScopeInput = {
  readonly tabRef: WindowWorkspaceRef | null
  readonly botsEnabled: boolean
  readonly bots: readonly Bot[]
  readonly groups: readonly BotGroup[]
  /** True once the bot host's catalog read succeeded. */
  readonly botHostListed: boolean
  /** True when the bot host's catalog read failed (host not marked down, list temporarily unavailable). */
  readonly botHostListFailed?: boolean
  readonly botHostDown: BotHostDown
  readonly folderWorkspaces: readonly FolderWorkspace[]
  readonly projectGroups: readonly ProjectGroup[]
  readonly worktrees: readonly Worktree[]
  readonly repoOf: (worktree: Pick<Worktree, 'repoId' | 'hostId'>) => Repo | undefined
  readonly defaultHostId?: ExecutionHostId
  readonly discoveryCompleted: boolean
  readonly remembered?: RememberedTabWindowSource | null
}

function fallbackLabelFromWorktreeKey(workspaceKey: string): string | null {
  const separator = workspaceKey.indexOf('::')
  if (separator === -1) {
    return null
  }
  const rawPath = workspaceKey.slice(separator + 2).replace(/[\\/]+$/, '')
  if (!rawPath) {
    return null
  }
  const lastSlash = Math.max(rawPath.lastIndexOf('/'), rawPath.lastIndexOf('\\'))
  const segment = lastSlash >= 0 ? rawPath.slice(lastSlash + 1) : rawPath
  return segment || null
}

function worktreeLabel(worktree: Worktree): string | null {
  if (worktree.displayName) {
    return worktree.displayName
  }
  if (worktree.branch) {
    return worktree.branch.replace(/^refs\/heads\//, '')
  }
  return fallbackLabelFromWorktreeKey(worktree.id)
}

/** Resolve which sidebar surface a popped-out tab window should render for its source workspace or bot. */
export function resolveTabWindowSidebarScope(
  input: ResolveTabWindowSidebarScopeInput
): TabWindowSidebarScope {
  const { tabRef, folderWorkspaces, projectGroups } = input
  if (!tabRef) {
    return { kind: 'pending' }
  }
  if (tabRef.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
    return { kind: 'floating' }
  }

  const physicalKey = physicalWorkspaceOf(tabRef.workspaceKey)
  const parsedWorkspace = parseWorkspaceKey(physicalKey)
  const folder =
    parsedWorkspace?.type === 'folder'
      ? (folderWorkspaces.find(
          (candidate) =>
            candidate.id === parsedWorkspace.folderWorkspaceId &&
            getFolderWorkspaceHostId(candidate, projectGroups) === tabRef.hostId
        ) ?? null)
      : null
  const source: TabWindowSource = {
    tabRef,
    physicalKey,
    folder,
    folderIsListed: projectGroups.some((group) => group.id === folder?.projectGroupId)
  }

  if (input.botsEnabled && workspaceMayHaveAgent(tabRef.workspaceKey)) {
    return resolveBotSource(input, source)
  }
  return parsedWorkspace?.type === 'folder'
    ? resolveFolderSource(input, source)
    : resolveWorktreeSource(input, tabRef)
}

type TabWindowSource = {
  readonly tabRef: WindowWorkspaceRef
  /** The workspace behind a bot's per-person key. */
  readonly physicalKey: string
  readonly folder: FolderWorkspace | null
  /** The sidebar shows a folder workspace only under a known project group. */
  readonly folderIsListed: boolean
}

type UnavailableReason = Extract<TabWindowSidebarScope, { kind: 'unavailable' }>['reason']

function unavailable(reason: UnavailableReason, label: string | null): TabWindowSidebarScope {
  return { kind: 'unavailable', reason, label }
}

function botScope(
  hostId: ExecutionHostId,
  homeWorkspaceKey: string,
  botId: string,
  name: string | null
): TabWindowSidebarScope {
  return { kind: 'bot', claim: { kind: 'bot', hostId, homeWorkspaceKey, botId }, name }
}

function listedFolderScope(folder: FolderWorkspace): TabWindowSidebarScope {
  return folder.isArchived
    ? unavailable('workspace-archived', folder.name)
    : { kind: 'workspace', name: folder.name }
}

function resolveBotSource(
  input: ResolveTabWindowSidebarScopeInput,
  source: TabWindowSource
): TabWindowSidebarScope {
  const { remembered } = input
  const { tabRef, physicalKey, folder } = source
  const rememberedName = remembered?.name ?? null

  const resolvedAgent = resolveWorkspaceAgent(input.bots, tabRef.workspaceKey, tabRef.hostId)
  if (resolvedAgent) {
    const { agent, catalogHostId } = resolvedAgent
    return botScope(
      catalogHostId,
      folderWorkspaceKey(agent.folderWorkspaceId),
      agent.id,
      agent.name
    )
  }
  const group = input.groups.find(
    (candidate) =>
      candidate.hostId === tabRef.hostId &&
      folderWorkspaceKey(candidate.folderWorkspaceId) === physicalKey
  )
  if (group) {
    return botScope(group.hostId, physicalKey, group.id, group.name)
  }

  // A per-person key only ever names a bot's workspace.
  if (physicalKey !== tabRef.workspaceKey) {
    return (
      resolveUnreadableBotHost(input, source, rememberedName) ??
      unavailable('bot-deleted', rememberedName)
    )
  }
  if (folder && source.folderIsListed) {
    return listedFolderScope(folder)
  }
  const unreadable = resolveUnreadableBotHost(input, source, rememberedName ?? folder?.name ?? null)
  if (unreadable) {
    return unreadable
  }
  if (remembered?.kind === 'bot') {
    return unavailable('bot-deleted', remembered.name)
  }
  if (folder) {
    return unavailable(folder.isArchived ? 'workspace-archived' : 'bot-deleted', folder.name)
  }
  return input.discoveryCompleted
    ? unavailable('workspace-deleted', rememberedName)
    : { kind: 'pending' }
}

/** Null once the bot host's catalog was read, so a missing bot really is gone. */
function resolveUnreadableBotHost(
  { botHostDown, botHostListed, botHostListFailed, remembered }: ResolveTabWindowSidebarScopeInput,
  { tabRef, physicalKey }: TabWindowSource,
  unavailableLabel: string | null
): TabWindowSidebarScope | null {
  if (botHostDown !== null) {
    return botScope(tabRef.hostId, physicalKey, '', remembered?.name ?? null)
  }
  if (botHostListFailed) {
    return unavailable('bot-unavailable', unavailableLabel)
  }
  return botHostListed ? null : { kind: 'pending' }
}

function resolveFolderSource(
  { discoveryCompleted, remembered }: ResolveTabWindowSidebarScopeInput,
  { folder, folderIsListed }: TabWindowSource
): TabWindowSidebarScope {
  if (folder && (folderIsListed || folder.isArchived)) {
    return listedFolderScope(folder)
  }
  return discoveryCompleted
    ? unavailable('workspace-deleted', remembered?.name ?? folder?.name ?? null)
    : { kind: 'pending' }
}

function resolveWorktreeSource(
  input: ResolveTabWindowSidebarScopeInput,
  tabRef: WindowWorkspaceRef
): TabWindowSidebarScope {
  const { repoOf, defaultHostId = LOCAL_EXECUTION_HOST_ID, remembered } = input
  const worktree = input.worktrees.find(
    (candidate) =>
      candidate.id === tabRef.workspaceKey &&
      getWorktreeExecutionHostId(candidate, repoOf(candidate), defaultHostId) === tabRef.hostId
  )
  if (worktree) {
    const label = worktreeLabel(worktree)
    if (worktree.isArchived) {
      return unavailable('workspace-archived', label)
    }
    return isWorktreeRetiredByRemoval(worktree)
      ? unavailable('workspace-deleted', label ?? remembered?.name ?? null)
      : { kind: 'workspace', name: label }
  }
  return input.discoveryCompleted
    ? unavailable(
        'workspace-deleted',
        remembered?.name ?? fallbackLabelFromWorktreeKey(tabRef.workspaceKey)
      )
    : { kind: 'pending' }
}
