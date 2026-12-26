import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { filterWorkspaceRows } from '../../../../../shared/workspace-session/workspace-session-stranded-partition-adoption'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { buildOwnedEditorFileId } from '@/store/slices/editor/file-ids/editor-file-ids'

/** Only this browser knows which files it opened, so a reload reopens them from here. */
function openedFileTabs(session: WorkspaceSessionState): Partial<WorkspaceSessionState> {
  const openFilesByWorktree: WorkspaceSessionState['openFilesByWorktree'] = {}
  const unifiedTabs: WorkspaceSessionState['unifiedTabs'] = {}
  const workspaceIds = new Set<string>()
  for (const [worktreeId, saved] of ownWorkspaceEntries(session.openFilesByWorktree ?? {})) {
    const files = saved.filter((file) => !file.mirroredFromRuntimeSession)
    if (files.length === 0) {
      continue
    }
    workspaceIds.add(normalizeWorkspaceSessionKeyToWorkspaceId(worktreeId))
    // Unsaved text stays out: going over the browser's small storage limit would save nothing at all.
    openFilesByWorktree[worktreeId] = files.map(
      ({
        dirtyDraftContent: _text,
        lastKnownDiskSignature: _base,
        strandedDrafts: _other,
        ...file
      }) => file
    )
    const fileIds = new Set(
      files.map((file) =>
        buildOwnedEditorFileId(file.filePath, worktreeId, file.runtimeEnvironmentId)
      )
    )
    unifiedTabs[worktreeId] = (session.unifiedTabs?.[worktreeId] ?? []).filter((tab) =>
      fileIds.has(tab.entityId)
    )
  }
  // The host lays out every other workspace.
  const layout = filterWorkspaceRows(session, (workspaceId) => workspaceIds.has(workspaceId))
  return {
    openFilesByWorktree,
    unifiedTabs,
    tabGroups: layout.tabGroups,
    tabGroupLayouts: layout.tabGroupLayouts,
    activeGroupIdByWorktree: layout.activeGroupIdByWorktree,
    activeFileIdByWorktree: layout.activeFileIdByWorktree,
    activeTabTypeByWorktree: layout.activeTabTypeByWorktree
  }
}

export function sanitizeWebRuntimeWorkspaceSession(
  session: WorkspaceSessionState
): WorkspaceSessionState {
  const defaults = getDefaultWorkspaceSession()
  return {
    ...defaults,
    // Host supplies live tabs; browser-persisted handles replay stale selectors after re-pair or host restart.
    ...openedFileTabs(session),
    activeRepoId: session.activeRepoId ?? null,
    activeWorktreeId: session.activeWorktreeId ?? null,
    browserUrlHistory: session.browserUrlHistory ?? defaults.browserUrlHistory,
    lastVisitedAtByWorktreeId: session.lastVisitedAtByWorktreeId
  }
}
