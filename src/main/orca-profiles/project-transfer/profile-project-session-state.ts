import {
  ownedEditorFileId,
  savedBareEditorFiles
} from '#shared/workspace-session/workspace-session-pane-ownership'
import { mayBeWslMovedRepo } from '../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  SESSION_FIELDS_PRUNED_BY_OWNER_KEY,
  sessionFieldsRemovedWithWorkspace
} from './profile-project-session-field-disposition'
import { removeWorkspaceSessionOwners } from '../../persistence/restoring-sessions/session-owner-removal'
import { isRepoWorktreeId, ownerKeyBelongsToRepo } from './profile-project-worktree-identity'

function mergeTerminalTopologyRevisions(
  base: Record<string, number> | undefined,
  incoming: Record<string, number> | undefined
): Record<string, number> {
  const merged = { ...base }
  for (const [worktreeId, revision] of Object.entries(incoming ?? {})) {
    merged[worktreeId] = Math.max(merged[worktreeId] ?? 0, revision)
  }
  return merged
}

export function mergeHostWorkspaceSessions(
  existing: Partial<Record<ExecutionHostId, WorkspaceSessionState>> | undefined,
  incoming: Partial<Record<ExecutionHostId, WorkspaceSessionState>>,
  occupied?: ReadonlySet<string>
): Partial<Record<ExecutionHostId, WorkspaceSessionState>> {
  const next: Partial<Record<ExecutionHostId, WorkspaceSessionState>> = { ...existing }
  for (const [hostId, session] of Object.entries(incoming)) {
    if (!session) {
      continue
    }
    next[hostId as ExecutionHostId] = mergeWorkspaceSessions(
      next[hostId as ExecutionHostId],
      session,
      occupied
    )
  }
  return next
}

/** Separate editor IDs before merging two profiles can erase which one set a preference. */
function separateEditorIds(
  session: WorkspaceSessionState,
  occupied: ReadonlySet<string>
): WorkspaceSessionState {
  if (occupied.size === 0) {
    return session
  }
  const rekeys = new Map<string, string>()
  for (const [path, file] of savedBareEditorFiles(session)) {
    if (occupied.has(path) && file.language === 'markdown') {
      rekeys.set(path, ownedEditorFileId(path, file.worktreeId, file.runtimeEnvironmentId))
    }
  }
  if (rekeys.size === 0) {
    return session
  }
  const remap = (id: string) => rekeys.get(id) ?? id
  return {
    ...session,
    unifiedTabs: Object.fromEntries(
      Object.entries(session.unifiedTabs ?? {}).map(([key, tabs]) => [
        key,
        tabs.map((tab) =>
          tab.contentType === 'editor' && rekeys.has(tab.entityId)
            ? { ...tab, entityId: remap(tab.entityId) }
            : tab
        )
      ])
    ),
    activeFileIdByWorktree: Object.fromEntries(
      Object.entries(session.activeFileIdByWorktree ?? {}).map(([key, id]) => [
        key,
        id && remap(id)
      ])
    ),
    markdownFrontmatterVisible: Object.fromEntries(
      Object.entries(session.markdownFrontmatterVisible ?? {}).map(([id, visible]) => [
        remap(id),
        visible
      ])
    )
  }
}

export function mergeWorkspaceSessions(
  existing: WorkspaceSessionState | undefined,
  transferred: WorkspaceSessionState,
  occupied?: ReadonlySet<string>
): WorkspaceSessionState {
  const base = existing ?? getDefaultWorkspaceSession()
  const incoming = separateEditorIds(
    transferred,
    occupied ?? new Set(savedBareEditorFiles(base).keys())
  )
  return {
    ...base,
    // Borrow focus scalars together so the selected worktree retains its repo and host.
    activeRepoId: base.activeRepoId ?? incoming.activeRepoId,
    activeWorkspaceExecutionHostId:
      base.activeWorkspaceExecutionHostId ?? incoming.activeWorkspaceExecutionHostId,
    tabsByWorktree: { ...base.tabsByWorktree, ...incoming.tabsByWorktree },
    terminalLayoutsByTabId: {
      ...base.terminalLayoutsByTabId,
      ...incoming.terminalLayoutsByTabId
    },
    ...(base.localOnlyScrollbackByTabId || incoming.localOnlyScrollbackByTabId
      ? {
          localOnlyScrollbackByTabId: {
            ...base.localOnlyScrollbackByTabId,
            ...incoming.localOnlyScrollbackByTabId
          }
        }
      : {}),
    openFilesByWorktree: { ...base.openFilesByWorktree, ...incoming.openFilesByWorktree },
    markdownFrontmatterVisible: {
      ...base.markdownFrontmatterVisible,
      ...incoming.markdownFrontmatterVisible
    },
    browserTabsByWorktree: {
      ...base.browserTabsByWorktree,
      ...incoming.browserTabsByWorktree
    },
    browserPagesByWorkspace: {
      ...base.browserPagesByWorkspace,
      ...incoming.browserPagesByWorkspace
    },
    activeBrowserTabIdByWorktree: {
      ...base.activeBrowserTabIdByWorktree,
      ...incoming.activeBrowserTabIdByWorktree
    },
    activeFileIdByWorktree: {
      ...base.activeFileIdByWorktree,
      ...incoming.activeFileIdByWorktree
    },
    activeTabTypeByWorktree: {
      ...base.activeTabTypeByWorktree,
      ...incoming.activeTabTypeByWorktree
    },
    activeTabIdByWorktree: { ...base.activeTabIdByWorktree, ...incoming.activeTabIdByWorktree },
    unifiedTabs: { ...base.unifiedTabs, ...incoming.unifiedTabs },
    tabGroups: { ...base.tabGroups, ...incoming.tabGroups },
    tabGroupLayouts: { ...base.tabGroupLayouts, ...incoming.tabGroupLayouts },
    activeGroupIdByWorktree: {
      ...base.activeGroupIdByWorktree,
      ...incoming.activeGroupIdByWorktree
    },
    lastVisitedAtByWorktreeId: {
      ...base.lastVisitedAtByWorktreeId,
      ...incoming.lastVisitedAtByWorktreeId
    },
    defaultTerminalTabsAppliedByWorktreeId: {
      ...base.defaultTerminalTabsAppliedByWorktreeId,
      ...incoming.defaultTerminalTabsAppliedByWorktreeId
    },
    terminalPtyIncarnationsByPaneKey: {
      ...base.terminalPtyIncarnationsByPaneKey,
      ...incoming.terminalPtyIncarnationsByPaneKey
    },
    terminalTopologyRevisionByRepoId: mergeTerminalTopologyRevisions(
      base.terminalTopologyRevisionByRepoId,
      incoming.terminalTopologyRevisionByRepoId
    ),
    terminalSurfaceTombstonesByPaneKey: {
      ...base.terminalSurfaceTombstonesByPaneKey,
      ...incoming.terminalSurfaceTombstonesByPaneKey
    },
    ...(base.sleepingAgentSessionsByPaneKey || incoming.sleepingAgentSessionsByPaneKey
      ? {
          sleepingAgentSessionsByPaneKey: {
            ...base.sleepingAgentSessionsByPaneKey,
            ...incoming.sleepingAgentSessionsByPaneKey
          }
        }
      : {}),
    activeWorktreeIdsOnShutdown: [
      ...(base.activeWorktreeIdsOnShutdown ?? []),
      ...(incoming.activeWorktreeIdsOnShutdown ?? [])
    ],
    activeWorktreeId: base.activeWorktreeId ?? incoming.activeWorktreeId,
    activeWorkspaceKey: base.activeWorkspaceKey ?? incoming.activeWorkspaceKey,
    activeTabId: base.activeTabId ?? incoming.activeTabId
  }
}

export function removeRepoFromHostWorkspaceSessions(
  sessions: Partial<Record<ExecutionHostId, WorkspaceSessionState>> | undefined,
  repoId: string
): Partial<Record<ExecutionHostId, WorkspaceSessionState>> {
  // A moved repo's id names its host's live workspaces too; an unreadable record spares every repo.
  if (mayBeWslMovedRepo(repoId)) {
    return sessions ?? {}
  }
  let next: Partial<Record<ExecutionHostId, WorkspaceSessionState>> | null = sessions ? null : {}
  for (const [hostId, session] of Object.entries(sessions ?? {})) {
    const updated = removeRepoFromWorkspaceSession(session, repoId)
    if (next) {
      Reflect.set(next, hostId, updated)
    } else if (updated !== session) {
      next = { ...sessions }
      Reflect.set(next, hostId, updated)
    }
  }
  return next ?? sessions ?? {}
}

export function removeRepoFromWorkspaceSession(
  session: WorkspaceSessionState | undefined,
  repoId: string
): WorkspaceSessionState {
  const base = session ?? getDefaultWorkspaceSession()
  // Workspace removal owns the per-workspace field census, including tab, pane and file entries;
  // the rules below cover keys no workspace owner names (bare repo IDs, orphaned rows).
  const ownerKeys = new Set<string>()
  for (const field of [
    'tabsByWorktree',
    'browserTabsByWorktree',
    ...sessionFieldsRemovedWithWorkspace('ownerKey')
  ] as const) {
    for (const ownerKey of Object.keys(base[field] ?? {})) {
      if (ownerKeyBelongsToRepo(ownerKey, repoId)) {
        ownerKeys.add(ownerKey)
      }
    }
  }
  const afterOwners = ownerKeys.size > 0 ? removeWorkspaceSessionOwners(base, ownerKeys)! : base
  let next: WorkspaceSessionState | null = null
  const draft = (): WorkspaceSessionState => (next ??= { ...afterOwners })
  // A remaining file may share the path, but only the moved file held the override.
  const visible = afterOwners.markdownFrontmatterVisible
  if (afterOwners !== base && visible && Object.keys(visible).length > 0) {
    let retained: Record<string, boolean> | undefined
    for (const [id, { worktreeId }] of savedBareEditorFiles(base, visible)) {
      if (ownerKeyBelongsToRepo(worktreeId, repoId)) {
        retained ??= { ...visible }
        delete retained[id]
      }
    }
    if (retained) {
      draft().markdownFrontmatterVisible = retained
    }
  }
  for (const field of SESSION_FIELDS_PRUNED_BY_OWNER_KEY) {
    const raw: unknown = (next ?? afterOwners)[field]

    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      continue
    }
    let copy: Record<string, unknown> | null = null
    for (const key of Object.keys(raw)) {
      if (ownerKeyBelongsToRepo(key, repoId)) {
        copy ??= { ...raw }
        delete copy[key]
      }
    }
    if (copy) {
      Reflect.set(draft(), field, copy)
    }
  }
  if (afterOwners.terminalSurfaceTombstonesByPaneKey) {
    const tombstones = afterOwners.terminalSurfaceTombstonesByPaneKey

    let copy: typeof tombstones | null = null
    for (const [key, tombstone] of Object.entries(tombstones)) {
      if (ownerKeyBelongsToRepo(tombstone.worktreeId, repoId)) {
        copy ??= { ...tombstones }
        delete copy[key]
      }
    }
    if (copy) {
      draft().terminalSurfaceTombstonesByPaneKey = copy
    }
  }
  if (afterOwners.activeWorktreeId && isRepoWorktreeId(repoId, afterOwners.activeWorktreeId)) {
    draft().activeWorktreeId = null
  }
  const activeScope = afterOwners.activeWorkspaceKey
    ? parseWorkspaceKey(afterOwners.activeWorkspaceKey)
    : null
  if (activeScope?.type === 'worktree' && isRepoWorktreeId(repoId, activeScope.worktreeId)) {
    draft().activeWorkspaceKey = null
  }
  if (
    afterOwners.activeWorktreeIdsOnShutdown?.some((worktreeId) =>
      isRepoWorktreeId(repoId, worktreeId)
    )
  ) {
    draft().activeWorktreeIdsOnShutdown = afterOwners.activeWorktreeIdsOnShutdown?.filter(
      (worktreeId) => !isRepoWorktreeId(repoId, worktreeId)
    )
  }
  return next ?? afterOwners
}
