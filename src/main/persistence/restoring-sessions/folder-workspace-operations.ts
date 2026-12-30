import { cleanupGate, cleanupTarget } from '../../workspaces/removal/cleanup-gate'
import { getFolderWorkspaceWorktreeHostId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { FOLDER_WORKSPACE_REMOVAL_DOMAINS, type ProfileSaveDomains } from '../profile-save-domains'
import { randomUUID } from 'node:crypto'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { normalizeFolderWorkspaceName } from '../../../shared/folder-workspaces/folder-workspaces'
import { getNextProjectGroupOrder } from '../../../shared/project/groups/project-groups'
import { normalizeStoredTaskSourceContext } from '../../../shared/work-items/task-source-context'
import { normalizeWorkspaceLinkedItem } from '../../../shared/workspace-attachments/workspace-linked-item'
import { isWorkspaceLinkedItemSourceContextMatch } from '../../../shared/workspace-attachments/workspace-linked-item-source-context'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { retireAtRestCommandContext } from '../../native-chat/agent-session-wire/options/at-rest-command-context'
import { removeWorkspaceSessionOwnerEverywhere } from './session-owner-removal'
import { keepsWslMovedFolderSessions } from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { findRepoRowForHostScopedWrite } from '../tracking-repos/repo-update-operations'
import type { WorkspaceAttachmentMutation } from '../../../shared/workspace-attachments/workspace-attachment-mutation'
import { normalizeWorkspaceAttachmentUpdate } from '../../../shared/workspace-attachments/workspace-attachments'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import {
  folderWorkspaceWriteOptions,
  notifyFolderWorkspaceOwnershipGone
} from './folder-workspace-write-options'
import type { StateWriteOptions } from '../loading-store/profile-writing/write-scheduling'
import { findFolderWorkspace } from './folder-workspace-index'
import type { DiffCommentBaseMutation } from '../../../shared/file-review/diff-comment-mutation'
import { applyDiffCommentWrite } from '../../../shared/file-review/diff-comment-mutation'

export type FolderWorkspaceMutationOperations = {
  state: PersistedState
  scheduleSave: (domains: ProfileSaveDomains, options?: StateWriteOptions) => void
  removeWorkspaceLineageForRemovedFolder: (folderWorkspaceId: string) => void
  pruneMobileClientTabSelections: (matchesWorktreeId: (worktreeId: string) => boolean) => void
  hydrateRepo: (repo: Repo) => Repo
}

export class FolderWorkspacePersistenceOperations {
  constructor(private readonly operations: FolderWorkspaceMutationOperations) {}

  private get state(): PersistedState {
    return this.operations.state
  }

  getFolderWorkspaces(): FolderWorkspace[] {
    return [...(this.state.folderWorkspaces ?? [])].sort(
      (left, right) => right.sortOrder - left.sortOrder || left.name.localeCompare(right.name)
    )
  }

  /** Keyed, not a scan (`findFolderWorkspace`). */
  getFolderWorkspace(id: string): FolderWorkspace | undefined {
    return findFolderWorkspace(this.state.folderWorkspaces ?? [], id)
  }

  createFolderWorkspace(input: {
    /** Not `id`, so a copied workspace still gets its own. */
    workspaceId?: string
    projectGroupId: string
    name?: string
    folderPath?: string | null
    linkedTask?: FolderWorkspace['linkedTask']
    linkedItems?: FolderWorkspace['linkedItems']
    linkedTaskSourceContext?: FolderWorkspace['linkedTaskSourceContext']
    connectionId?: string | null
    creatorProvenance?: FolderWorkspace['creatorProvenance']
    createdWithAgent?: FolderWorkspace['createdWithAgent']
    pendingFirstAgentMessageRename?: boolean
  }): FolderWorkspace {
    const group = (this.state.projectGroups ?? []).find(
      (entry) => entry.id === input.projectGroupId
    )
    // Use the group path only when the supplied path is absent or blank.
    const folderPath =
      typeof input.folderPath === 'string' && input.folderPath.trim().length > 0
        ? input.folderPath
        : group?.parentPath?.trim()
    if (!group || !folderPath) {
      throw new Error('Folder-backed project group not found.')
    }
    const now = Date.now()
    const linkedTask = normalizeWorkspaceLinkedItem(input.linkedTask)
    const sourceContext = normalizeStoredTaskSourceContext(input.linkedTaskSourceContext)
    const attachmentUpdates =
      input.linkedItems === undefined
        ? undefined
        : normalizeWorkspaceAttachmentUpdate(undefined, {
            linkedItems: input.linkedItems,
            linkedWorkItem: linkedTask,
            linkedTaskSourceContext: sourceContext
          })
    const workspace: FolderWorkspace = {
      id: input.workspaceId ?? randomUUID(),
      projectGroupId: group.id,
      name: normalizeFolderWorkspaceName(input.name, `${group.name} workspace`),
      folderPath,
      connectionId: input.connectionId ?? group.connectionId ?? null,
      ...(input.creatorProvenance ? { creatorProvenance: input.creatorProvenance } : {}),
      linkedTask: attachmentUpdates ? (attachmentUpdates.linkedWorkItem ?? null) : linkedTask,
      ...(attachmentUpdates ? { linkedItems: attachmentUpdates.linkedItems } : {}),
      linkedTaskSourceContext: attachmentUpdates
        ? attachmentUpdates.linkedTaskSourceContext
        : isWorkspaceLinkedItemSourceContextMatch(linkedTask, sourceContext)
          ? sourceContext
          : null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: now,
      ...(input.createdWithAgent ? { createdWithAgent: input.createdWithAgent } : {}),
      // A host-allocated thread chooses its agent after workspace creation.
      ...(input.pendingFirstAgentMessageRename === true &&
      (input.createdWithAgent || input.workspaceId)
        ? { pendingFirstAgentMessageRename: true }
        : {}),
      // Workspace creation establishes its first Recent stamp.
      lastActivityAt: ORCA_SIDEBAR_INPUTS_IS_MAIN ? now : 0,
      createdAt: now,
      updatedAt: now
    }
    const target = cleanupTarget(
      folderWorkspaceKey(workspace.id),
      getFolderWorkspaceWorktreeHostId(workspace),
      workspace.id,
      workspace.folderPath
    )
    cleanupGate.assertWritable(target)
    cleanupGate.changed(target)
    this.state.folderWorkspaces = [workspace, ...(this.state.folderWorkspaces ?? [])]
    this.operations.scheduleSave(['folderWorkspaces'])
    return workspace
  }

  updateFolderWorkspace(
    id: string,
    updates: Partial<
      Pick<
        FolderWorkspace,
        | 'name'
        | 'folderPath'
        | 'linkedTask'
        | 'linkedItems'
        | 'linkedTaskSourceContext'
        | 'comment'
        | 'isArchived'
        | 'isUnread'
        | 'isPinned'
        | 'sortOrder'
        | 'manualOrder'
        | 'workspaceStatus'
        | 'createdWithAgent'
        | 'pendingFirstAgentMessageRename'
        | 'firstAgentMessageRenameError'
        | 'lastActivityAt'
        | 'smartTier'
        | 'smartAt'
        | 'lastTerminalUseAt'
        | 'diffComments'
        | 'externalConversations'
        | 'botOwner'
      >
    > &
      WorkspaceAttachmentMutation &
      DiffCommentBaseMutation
  ): FolderWorkspace | null {
    const workspace = this.getFolderWorkspace(id)
    if (!workspace) {
      return null
    }
    const { isUnread, isArchived, folderPath, isPinned } = workspace
    const target = cleanupTarget(
      folderWorkspaceKey(id),
      getFolderWorkspaceWorktreeHostId(workspace),
      id,
      folderPath
    )
    cleanupGate.assertWritable(target)
    if (updates.folderPath) {
      cleanupGate.assertWritable({ ...target, roots: [updates.folderPath] })
    }
    const linkedUpdates = normalizeWorkspaceAttachmentUpdate(
      {
        linkedItems: workspace.linkedItems,
        linkedWorkItem: workspace.linkedTask,
        linkedTaskSourceContext: workspace.linkedTaskSourceContext
      },
      {
        linkedItemsBase: updates.linkedItemsBase,
        linkedItems: updates.linkedItems,
        linkedWorkItem: updates.linkedTask,
        linkedTaskSourceContext: updates.linkedTaskSourceContext
      }
    )
    if (linkedUpdates.linkedItems !== undefined) {
      workspace.linkedItems = linkedUpdates.linkedItems
    }
    if (linkedUpdates.linkedWorkItem !== undefined) {
      updates = { ...updates, linkedTask: linkedUpdates.linkedWorkItem }
    }
    if (linkedUpdates.linkedTaskSourceContext !== undefined) {
      updates = { ...updates, linkedTaskSourceContext: linkedUpdates.linkedTaskSourceContext }
    }
    if (updates.name !== undefined) {
      workspace.name = normalizeFolderWorkspaceName(updates.name, workspace.name)
    }
    if (typeof updates.folderPath === 'string' && updates.folderPath.trim().length > 0) {
      const previous = workspace.folderPath
      workspace.folderPath = updates.folderPath
      if (previous !== workspace.folderPath) {
        cleanupGate.retireFolder(workspace.id)
        retireAtRestCommandContext(folderWorkspaceKey(workspace.id))
      }
    }
    if (updates.linkedTask !== undefined) {
      workspace.linkedTask = normalizeWorkspaceLinkedItem(updates.linkedTask)
      if (
        workspace.linkedTaskSourceContext &&
        !isWorkspaceLinkedItemSourceContextMatch(
          workspace.linkedTask,
          workspace.linkedTaskSourceContext
        )
      ) {
        workspace.linkedTaskSourceContext = null
      }
    }
    if (updates.linkedTaskSourceContext !== undefined) {
      const linkedTaskSourceContext = normalizeStoredTaskSourceContext(
        updates.linkedTaskSourceContext
      )
      workspace.linkedTaskSourceContext = isWorkspaceLinkedItemSourceContextMatch(
        workspace.linkedTask,
        linkedTaskSourceContext
      )
        ? linkedTaskSourceContext
        : null
    }
    for (const key of [
      'comment',
      'isArchived',
      'isUnread',
      'isPinned',
      'workspaceStatus',
      'createdWithAgent',
      'pendingFirstAgentMessageRename',
      'firstAgentMessageRenameError',
      'externalConversations'
    ] as const) {
      if (updates[key] !== undefined) {
        Object.assign(workspace, { [key]: updates[key] })
      }
    }
    if (updates.sortOrder !== undefined && Number.isFinite(updates.sortOrder)) {
      workspace.sortOrder = updates.sortOrder
    }
    if (updates.manualOrder !== undefined) {
      if (Number.isFinite(updates.manualOrder)) {
        workspace.manualOrder = updates.manualOrder
      } else {
        delete workspace.manualOrder
      }
    }
    if (updates.lastActivityAt !== undefined && Number.isFinite(updates.lastActivityAt)) {
      workspace.lastActivityAt = updates.lastActivityAt
    }
    // Presence clears an absent tier to Rest; update its timestamp as a pair.
    if ('smartTier' in updates) {
      workspace.smartTier = updates.smartTier
      workspace.smartAt = updates.smartAt
    }
    if (updates.lastTerminalUseAt !== undefined && Number.isFinite(updates.lastTerminalUseAt)) {
      workspace.lastTerminalUseAt = updates.lastTerminalUseAt
    }
    if (updates.diffComments !== undefined || updates.deliveredDiffCommentSnapshots !== undefined) {
      workspace.diffComments = applyDiffCommentWrite(workspace.diffComments, updates)
    }
    if ('botOwner' in updates) {
      workspace.botOwner = updates.botOwner
    }
    if (
      workspace.isPinned !== isPinned ||
      workspace.isArchived !== isArchived ||
      workspace.folderPath !== folderPath
    ) {
      cleanupGate.changed(target)
      if (workspace.folderPath !== folderPath) {
        cleanupGate.changed({ ...target, roots: [workspace.folderPath] })
      }
    }
    workspace.updatedAt = Date.now()
    this.operations.scheduleSave(
      ['folderWorkspaces'],
      folderWorkspaceWriteOptions(workspace, updates, { isUnread, isArchived, folderPath })
    )
    return workspace
  }

  removeFolderWorkspace(id: string): boolean {
    const existing = this.state.folderWorkspaces?.find((workspace) => workspace.id === id)
    if (existing) {
      const target = cleanupTarget(
        folderWorkspaceKey(id),
        getFolderWorkspaceWorktreeHostId(existing),
        id,
        existing.folderPath
      )
      cleanupGate.assertWritable(target)
      cleanupGate.changed(target)
      cleanupGate.forget(target)
      cleanupGate.retireFolder(id)
    }
    const before = this.state.folderWorkspaces?.length ?? 0
    this.state.folderWorkspaces = (this.state.folderWorkspaces ?? []).filter(
      (workspace) => workspace.id !== id
    )
    if ((this.state.folderWorkspaces?.length ?? 0) === before) {
      return false
    }
    // A moved folder loses its local row only; its chats and the host's live copy stay.
    const keepSessions = keepsWslMovedFolderSessions(existing)
    if (!keepSessions) {
      removeWorkspaceSessionOwnerEverywhere(this.state, folderWorkspaceKey(id))
      this.operations.removeWorkspaceLineageForRemovedFolder(id)
      this.operations.pruneMobileClientTabSelections(
        (worktreeId) => worktreeId === folderWorkspaceKey(id)
      )
    }
    this.operations.scheduleSave(
      keepSessions ? ['folderWorkspaces'] : FOLDER_WORKSPACE_REMOVAL_DOMAINS
    )
    notifyFolderWorkspaceOwnershipGone(existing, id)
    return true
  }

  moveProjectToGroup(target: RepoHostTarget, groupId: string | null, order?: number): Repo | null {
    const repo = findRepoRowForHostScopedWrite(
      this.state.repos,
      target.id,
      getRepoExecutionHostId(target)
    )
    if (!repo) {
      return null
    }
    const normalizedGroupId =
      groupId && (this.state.projectGroups ?? []).some((group) => group.id === groupId)
        ? groupId
        : null
    const siblingRepos = this.state.repos.filter((entry) => entry !== repo)
    repo.projectGroupId = normalizedGroupId
    repo.projectGroupOrder =
      typeof order === 'number' && Number.isFinite(order)
        ? order
        : getNextProjectGroupOrder(siblingRepos, normalizedGroupId)
    this.operations.scheduleSave(['repos'])
    return this.operations.hydrateRepo(repo)
  }
}
