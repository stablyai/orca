/**
 * Once a move has paused a project, its workspaces' session stays exactly as the quiesce left it:
 * that slept state is what the move carries to the host, so a later renderer write must neither
 * change nor drop it. Every other workspace's rows, and the global fields, are taken as written.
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
  isLocalWslMoveRow,
  isWslMoveWorkspaceHostOwned,
  isWslMoveWorkspaceSessionFrozen,
  isWslMoveWorkspaceStillKnownMoved
} from '../quiescence/wsl-move-scope-guard'
import type { WslMoveRepoRow } from '../orchestration/wsl-move-background-backoff'
import { hostOwnedChatTabRows } from '../desktop-state/wsl-move-host-owned-chat-tabs'
import { canProveRepoIdsNotWslMoved } from '../desktop-state/wsl-moved-chat-record-lookup'

const CHAT_TAB_FIELDS = ['unifiedTabs', 'tabGroups', 'tabGroupLayouts'] as const

export function keepWslMoveFrozenSessions(
  next: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  isFrozen: (workspaceId: string) => boolean,
  // Committed moves only: the project's existing chats stay on this computer and keep working.
  acceptsChatTabs: (workspaceId: string) => boolean = () => false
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
    keepPriorRows(merged, prior, frozen)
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

/** For main's own writes: a workspace they leave out was closed, so only known moves are kept. */
export function keepWslMoveFrozenSessionsForStore(
  next: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined
): WorkspaceSessionState {
  return keepFrozenOr(next, prior, () => false)
}

/**
 * For a window's save. While a move record can't be read, that move may name any WSL project, and
 * the moved-chat record lists no move still under way: a workspace whose tabs the save omits and
 * that may be in WSL is kept, not closed.
 */
export function keepWslMoveFrozenSessionsForWindowSave(
  next: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  repos: readonly WslMoveRepoRow[]
): WorkspaceSessionState {
  return keepFrozenOr(next, prior, (workspaceId) => mayBeWslWorkspace(workspaceId, repos))
}

function keepFrozenOr(
  next: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  mayBeUnreadMove: (workspaceId: string) => boolean
): WorkspaceSessionState {
  const listed = (workspaceId: string): boolean =>
    Object.hasOwn(next.unifiedTabs ?? {}, workspaceId)
  if (isWslMoveFenceLoaded() && !isWslMoveFenceReadable()) {
    return keepWslMoveFrozenSessions(
      next,
      prior,
      (workspaceId) =>
        isWslMoveWorkspaceSessionFrozen(workspaceId) ||
        (!listed(workspaceId) && mayBeUnreadMove(workspaceId)),
      (workspaceId) => listed(workspaceId) && isWslMoveWorkspaceStillKnownMoved(workspaceId)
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
    (workspaceId) => isWslMoveWorkspaceHostOwned(workspaceId) && (provable || listed(workspaceId))
  )
}

/**
 * A folder key names no path, so any folder may be in WSL. A WSL project's worktree may sit on a
 * Windows drive, so its project's path counts too.
 */
function mayBeWslWorkspace(workspaceId: string, repos: readonly WslMoveRepoRow[]): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return true
  }
  const parsed = splitWorktreeIdForFilesystem(
    scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  )
  return (
    parsed !== null &&
    (mayBeInWslWithoutLookup(parsed.worktreePath) ||
      repos.some(
        (repo) =>
          repo.id === parsed.repoId && isLocalWslMoveRow(repo) && mayBeInWslWithoutLookup(repo.path)
      ))
  )
}
