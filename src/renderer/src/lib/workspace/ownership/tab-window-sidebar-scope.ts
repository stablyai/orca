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
  const {
    tabRef,
    botsEnabled,
    bots,
    groups,
    botHostListed,
    botHostListFailed = false,
    botHostDown,
    folderWorkspaces,
    projectGroups,
    worktrees,
    repoOf,
    defaultHostId = LOCAL_EXECUTION_HOST_ID,
    discoveryCompleted,
    remembered
  } = input

  if (!tabRef) {
    return { kind: 'pending' }
  }
  if (tabRef.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
    return { kind: 'floating' }
  }

  const physicalKey = physicalWorkspaceOf(tabRef.workspaceKey)
  const parsedWorkspace = parseWorkspaceKey(physicalKey)
  const matchingFolder =
    parsedWorkspace?.type === 'folder'
      ? (folderWorkspaces.find(
          (folder) =>
            folder.id === parsedWorkspace.folderWorkspaceId &&
            getFolderWorkspaceHostId(folder, projectGroups) === tabRef.hostId
        ) ?? null)
      : null
  const hasVisibleProjectGroup = Boolean(
    matchingFolder && projectGroups.some((group) => group.id === matchingFolder.projectGroupId)
  )

  if (botsEnabled && workspaceMayHaveAgent(tabRef.workspaceKey)) {
    const resolvedAgent = resolveWorkspaceAgent(bots, tabRef.workspaceKey, tabRef.hostId)
    if (resolvedAgent) {
      return {
        kind: 'bot',
        claim: {
          kind: 'bot',
          hostId: resolvedAgent.catalogHostId,
          homeWorkspaceKey: folderWorkspaceKey(resolvedAgent.agent.folderWorkspaceId),
          botId: resolvedAgent.agent.id
        },
        name: resolvedAgent.agent.name
      }
    }

    const matchingGroup = groups.find(
      (group) =>
        group.hostId === tabRef.hostId &&
        folderWorkspaceKey(group.folderWorkspaceId) === physicalKey
    )
    if (matchingGroup) {
      return {
        kind: 'bot',
        claim: {
          kind: 'bot',
          hostId: matchingGroup.hostId,
          homeWorkspaceKey: physicalKey,
          botId: matchingGroup.id
        },
        name: matchingGroup.name
      }
    }

    if (physicalKey !== tabRef.workspaceKey) {
      if (botHostDown !== null) {
        return {
          kind: 'bot',
          claim: {
            kind: 'bot',
            hostId: tabRef.hostId,
            homeWorkspaceKey: physicalKey,
            botId: ''
          },
          name: remembered?.name ?? null
        }
      }
      if (botHostListFailed) {
        return {
          kind: 'unavailable',
          reason: 'bot-unavailable',
          label: remembered?.name ?? null
        }
      }
      if (!botHostListed) {
        return { kind: 'pending' }
      }
      return {
        kind: 'unavailable',
        reason: 'bot-deleted',
        label: remembered?.name ?? null
      }
    }

    if (matchingFolder && hasVisibleProjectGroup) {
      return matchingFolder.isArchived
        ? { kind: 'unavailable', reason: 'workspace-archived', label: matchingFolder.name }
        : { kind: 'workspace', name: matchingFolder.name }
    }

    if (botHostDown !== null) {
      return {
        kind: 'bot',
        claim: {
          kind: 'bot',
          hostId: tabRef.hostId,
          homeWorkspaceKey: physicalKey,
          botId: ''
        },
        name: remembered?.name ?? null
      }
    }
    if (botHostListFailed) {
      return {
        kind: 'unavailable',
        reason: 'bot-unavailable',
        label: remembered?.name ?? matchingFolder?.name ?? null
      }
    }
    if (!botHostListed) {
      return { kind: 'pending' }
    }
    if (remembered?.kind === 'bot') {
      return {
        kind: 'unavailable',
        reason: 'bot-deleted',
        label: remembered.name
      }
    }
    if (matchingFolder) {
      return matchingFolder.isArchived
        ? { kind: 'unavailable', reason: 'workspace-archived', label: matchingFolder.name }
        : { kind: 'unavailable', reason: 'bot-deleted', label: matchingFolder.name }
    }
    if (!discoveryCompleted) {
      return { kind: 'pending' }
    }
    return {
      kind: 'unavailable',
      reason: 'workspace-deleted',
      label: remembered?.name ?? null
    }
  }

  if (parsedWorkspace?.type === 'folder') {
    if (matchingFolder && hasVisibleProjectGroup) {
      return matchingFolder.isArchived
        ? { kind: 'unavailable', reason: 'workspace-archived', label: matchingFolder.name }
        : { kind: 'workspace', name: matchingFolder.name }
    }
    if (matchingFolder?.isArchived) {
      return { kind: 'unavailable', reason: 'workspace-archived', label: matchingFolder.name }
    }
    if (!discoveryCompleted) {
      return { kind: 'pending' }
    }
    return {
      kind: 'unavailable',
      reason: 'workspace-deleted',
      label: remembered?.name ?? matchingFolder?.name ?? null
    }
  }

  const matchingWorktree =
    worktrees.find(
      (worktree) =>
        worktree.id === tabRef.workspaceKey &&
        getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId) === tabRef.hostId
    ) ?? null

  if (matchingWorktree) {
    const label = worktreeLabel(matchingWorktree)
    if (matchingWorktree.isArchived) {
      return { kind: 'unavailable', reason: 'workspace-archived', label }
    }
    if (isWorktreeRetiredByRemoval(matchingWorktree)) {
      return {
        kind: 'unavailable',
        reason: 'workspace-deleted',
        label: label ?? remembered?.name ?? null
      }
    }
    return { kind: 'workspace', name: label }
  }

  if (!discoveryCompleted) {
    return { kind: 'pending' }
  }
  return {
    kind: 'unavailable',
    reason: 'workspace-deleted',
    label: remembered?.name ?? fallbackLabelFromWorktreeKey(tabRef.workspaceKey)
  }
}
