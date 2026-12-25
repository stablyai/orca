/**
 * Once a move has paused a project, its workspaces' session stays exactly as the quiesce left it:
 * that slept state is what the move carries to the host, so a later renderer write must neither
 * change nor drop it, except the text of unsaved files, which the move's checksum leaves out:
 * people keep typing while it copies. Every other workspace's rows, and the global fields, are taken as written.
 * Once the host owns the project, its native chat tabs are taken as written too.
 */
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  mergeWorkspaceSessionArrayField,
  mergeWorkspaceSessionRecordField
} from '../../../../shared/workspace-session/workspace-session-host-records'
import {
  filterWorkspaceRows,
  withoutWorkspaces,
  workspaceIdsNamedByPartition
} from '../../../../shared/workspace-session/workspace-session-stranded-partition-adoption'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { mayBeInWslWithoutLookup } from '../quiescence/wsl-move-unread-journal-folders'
import {
  isWslMoveFenceLoaded,
  isWslMoveFenceReadable,
  hasWslMoveFrozenSessions,
  isWslMoveWorkspaceHostOwned,
  isWslMoveWorkspaceSessionFrozen,
  readableWslMoveFence,
  wslMoveProjectRefForWorkspace
} from '../quiescence/wsl-move-scope-guard'
import { openFilesWithUnsavedText, type UnsavedTextTaken } from './wsl-move-unsaved-text'
import { hostOwnedChatTabRows } from '../desktop-state/wsl-move-host-owned-chat-tabs'
import {
  canProveRepoIdsNotWslMoved,
  isWslMovedChatRecordReadable
} from '../desktop-state/wsl-moved-chat-record-lookup'

const CHAT_TAB_FIELDS = ['unifiedTabs', 'tabGroups', 'tabGroupLayouts'] as const

export function keepWslMoveFrozenSessions(
  next: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  isFrozen: (workspaceId: string) => boolean,
  // Committed moves only: the project's existing chats stay on this computer and keep working.
  acceptsChatTabs: (workspaceId: string) => boolean = () => false,
  unsavedTextTaken: (workspaceId: string) => UnsavedTextTaken = () => 'none'
): WorkspaceSessionState {
  const frozen = new Set<string>()
  for (const workspaceId of workspaceIdsNamedByPartition(next)) {
    if (isFrozen(workspaceId)) {
      frozen.add(workspaceId)
    }
  }
  for (const workspaceId of prior ? workspaceIdsNamedByPartition(prior) : []) {
    if (isFrozen(workspaceId)) {
      frozen.add(workspaceId)
    }
  }
  if (frozen.size === 0) {
    return next
  }
  const merged = withoutWorkspaces(next, frozen)
  if (prior) {
    const openFilesByWorktree = openFilesWithUnsavedText(
      prior.openFilesByWorktree,
      next.openFilesByWorktree,
      (workspaceId) => (frozen.has(workspaceId) ? unsavedTextTaken(workspaceId) : 'none')
    )
    keepPriorRows(merged, { ...prior, openFilesByWorktree }, frozen)
  }
  for (const workspaceId of frozen) {
    const chatRows = acceptsChatTabs(workspaceId)
      ? hostOwnedChatTabRows(merged, next, workspaceId)
      : null
    if (chatRows) {
      for (const field of CHAT_TAB_FIELDS) {
        mergeWorkspaceSessionRecordField(merged, field, chatRows)
      }
    }
  }
  return merged
}

function keepPriorRows(
  merged: WorkspaceSessionState,
  prior: WorkspaceSessionState,
  frozen: ReadonlySet<string>
): void {
  const kept = filterWorkspaceRows(prior, (workspaceId) => frozen.has(workspaceId))
  for (const [field, ownership] of Object.entries(WORKSPACE_SESSION_FIELD_OWNERSHIP)) {
    if (!isSessionField(field) || ownership === 'global' || ownership === 'hostPrivate') {
      continue
    }
    if (ownership === 'worktreeArray') {
      mergeWorkspaceSessionArrayField(merged, field, kept)
    } else {
      mergeWorkspaceSessionRecordField(merged, field, kept)
    }
  }
}

function isSessionField(field: string): field is keyof WorkspaceSessionState {
  return Object.hasOwn(WORKSPACE_SESSION_FIELD_OWNERSHIP, field)
}

export function keepWslMoveFrozenSessionsForStore(
  next: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined
): WorkspaceSessionState {
  if (isWslMoveFenceLoaded() && !isWslMoveFenceReadable() && !isWslMovedChatRecordReadable()) {
    // Neither file names a row-less moved workspace, so the renderer can't list one: a workspace
    // whose tabs the write omits and that may be in WSL is kept, not closed.
    return keepWslMoveFrozenSessions(
      next,
      prior,
      (workspaceId) =>
        !Object.hasOwn(next.unifiedTabs ?? {}, workspaceId) && mayBeWslWorkspace(workspaceId)
    )
  }
  if (!hasWslMoveFrozenSessions()) {
    return next
  }
  // Unprovable, the renderer may not list a row-less moved workspace: its absence is no close.
  const provable = canProveRepoIdsNotWslMoved()
  return keepWslMoveFrozenSessions(
    next,
    prior,
    isWslMoveWorkspaceSessionFrozen,
    (workspaceId) =>
      isWslMoveWorkspaceHostOwned(workspaceId) &&
      (provable || Object.hasOwn(next.unifiedTabs ?? {}, workspaceId)),
    unsavedTextTakenDuringMove
  )
}

/**
 * Windows list a project's files until its commit. A page loaded after that lists none, so a save
 * without text no longer means the file was saved; only a page from before the commit still has new
 * text, which counts until the host's copy is written.
 */
function unsavedTextTakenDuringMove(workspaceId: string): UnsavedTextTaken {
  if (!isWslMoveWorkspaceHostOwned(workspaceId)) {
    return 'all'
  }
  const ref = wslMoveProjectRefForWorkspace(workspaceId)
  const pending = readableWslMoveFence()?.sessionSeedPending
  const isPending =
    ref &&
    ('repoId' in ref
      ? pending?.repoIds.has(ref.repoId)
      : pending?.folderWorkspaceIds.has(ref.folderWorkspaceId))
  return isPending ? 'new' : 'none'
}

/** A folder key names no path, so any folder may be in WSL. */
function mayBeWslWorkspace(workspaceId: string): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return true
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const path = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return path !== undefined && mayBeInWslWithoutLookup(path)
}
