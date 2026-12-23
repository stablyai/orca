import { sourceControlTabRouteConflicts } from '../source-control-tab-scope'
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { loadWorkspaceLayout } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { saveWorkspaceLayout } from '../../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { buildEditorSessionData } from '../../workspace/persistence/workspace-session'
import { buildHydratedEditorSessionState } from '@/store/slices/editor/hydration/hydrated-editor-session-state'
import { buildHydratedTabState } from '@/store/slices/tabs/tabs-hydration'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isPullRequestTabVisibleForWorktree, pullRequestTabId } from './pull-request-tab'

const WORKTREE_ID = 'repo-1::/tmp/wt-pr'

describe('pull-request tab persistence and visibility gate', () => {
  it('survives save and restore across both layout-owner and window-owned hydration', () => {
    const id = pullRequestTabId(WORKTREE_ID)
    const prFile: OpenFile = {
      id,
      filePath: id,
      relativePath: 'PR #482',
      worktreeId: WORKTREE_ID,
      language: 'plaintext',
      isDirty: false,
      mode: 'pull-request',
      sourceControlOwnerHostId: 'ssh:remote'
    }

    const folderId = 'folder-1::/tmp/folder'
    const editorSession = buildEditorSessionData(
      [prFile],
      {},
      {},
      { [WORKTREE_ID]: id, [folderId]: id },
      { [WORKTREE_ID]: 'editor', [folderId]: 'editor' }
    )
    expect(editorSession.openFilesByWorktree).toEqual({})
    expect(editorSession.activeFileIdByWorktree).toEqual({
      [WORKTREE_ID]: id,
      [folderId]: id
    })
    expect(editorSession.activeTabTypeByWorktree).toEqual({
      [WORKTREE_ID]: 'editor',
      [folderId]: 'editor'
    })

    const session: WorkspaceSessionState = {
      activeRepoId: 'repo-1',
      activeWorktreeId: WORKTREE_ID,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      ...editorSession,
      unifiedTabs: {
        [WORKTREE_ID]: [
          {
            id,
            entityId: id,
            groupId: 'group-1',
            worktreeId: WORKTREE_ID,
            contentType: 'pull-request',
            sourceControlOwnerHostId: 'ssh:remote',
            label: 'PR #482',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 100
          }
        ]
      },
      tabGroups: {
        [WORKTREE_ID]: [
          {
            id: 'group-1',
            worktreeId: WORKTREE_ID,
            activeTabId: id,
            tabOrder: [id]
          }
        ]
      },
      tabGroupLayouts: {
        [WORKTREE_ID]: { type: 'leaf', groupId: 'group-1' }
      }
    }

    // Main-owned layout round trip keeps the pull-request tab intact.
    let nextId = 0
    const loaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, session, {
      mintId: () => `minted-${++nextId}`,
      mintLeafId: () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`
    })
    const saved = saveWorkspaceLayout(loaded)
    expect(saved.unifiedTabs?.[WORKTREE_ID]).toHaveLength(1)
    expect(saved.unifiedTabs?.[WORKTREE_ID]?.[0]).toMatchObject({
      id,
      entityId: id,
      contentType: 'pull-request',
      label: 'PR #482',
      sourceControlOwnerHostId: 'ssh:remote'
    })
    expect(saved.tabGroups?.[WORKTREE_ID]?.[0]?.activeTabId).toBe(id)

    // Window-owned hydration rebuilds the OpenFile and preserves the tab and selection.
    const validWorktrees = new Set([WORKTREE_ID])
    const hydratedEditor = buildHydratedEditorSessionState(session, validWorktrees, WORKTREE_ID)
    expect(hydratedEditor.state.openFiles).toEqual([prFile])
    const restored = buildHydratedEditorSessionState(
      { ...session, ...saved },
      validWorktrees,
      WORKTREE_ID
    ).state.openFiles[0]
    expect(
      sourceControlTabRouteConflicts(restored, {
        route: { executionHostId: 'ssh:remote', runtimeEnvironmentId: null },
        isTwin: true
      })
    ).toBe(false)
    expect(
      sourceControlTabRouteConflicts(restored, {
        route: { executionHostId: 'local', runtimeEnvironmentId: null },
        isTwin: true
      })
    ).toBe(true)
    expect(hydratedEditor.state.activeFileId).toBe(id)
    expect(hydratedEditor.state.activeTabType).toBe('editor')

    // Folder workspace with a regular open file alongside an active placed PR tab keeps the PR tab active.
    const folderSession: WorkspaceSessionState = {
      ...session,
      activeWorktreeId: folderId,
      openFilesByWorktree: {
        [folderId]: [
          {
            filePath: '/tmp/folder/README.md',
            relativePath: 'README.md',
            worktreeId: folderId,
            language: 'markdown'
          }
        ]
      },
      unifiedTabs: {
        ...session.unifiedTabs,
        [folderId]: [
          {
            id,
            entityId: id,
            groupId: 'group-folder',
            worktreeId: folderId,
            contentType: 'pull-request',
            label: 'PR #482',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 100
          }
        ]
      }
    }
    const folderHydrated = buildHydratedEditorSessionState(
      folderSession,
      new Set([folderId]),
      folderId
    )
    expect(folderHydrated.state.activeFileId).toBe(id)
    expect(folderHydrated.state.activeFileIdByWorktree[folderId]).toBe(id)
    expect(folderHydrated.state.activeTabType).toBe('editor')

    const hydratedTabs = buildHydratedTabState(session, validWorktrees)
    expect(hydratedTabs.unifiedTabsByWorktree[WORKTREE_ID]).toHaveLength(1)
    expect(hydratedTabs.unifiedTabsByWorktree[WORKTREE_ID]?.[0]?.contentType).toBe('pull-request')
    expect(hydratedTabs.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId).toBe(id)
  })

  it('reports the PR tab visible only when active in a group of the active workspace', () => {
    const id = pullRequestTabId(WORKTREE_ID)
    const tab = {
      id,
      entityId: id,
      groupId: 'group-1',
      worktreeId: WORKTREE_ID,
      contentType: 'pull-request' as const,
      label: 'PR #482',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 100
    }
    const baseState = {
      activeWorktreeId: WORKTREE_ID,
      groupsByWorktree: {
        [WORKTREE_ID]: [{ id: 'group-1', worktreeId: WORKTREE_ID, activeTabId: id, tabOrder: [id] }]
      },
      unifiedTabsByWorktree: { [WORKTREE_ID]: [tab] },
      openFiles: []
    }

    expect(isPullRequestTabVisibleForWorktree(baseState, WORKTREE_ID)).toBe(true)
    expect(isPullRequestTabVisibleForWorktree(baseState, 'repo-1::/tmp/other')).toBe(false)
    expect(
      isPullRequestTabVisibleForWorktree(
        {
          ...baseState,
          groupsByWorktree: {
            [WORKTREE_ID]: [
              { id: 'group-1', worktreeId: WORKTREE_ID, activeTabId: 'other-tab', tabOrder: [id] }
            ]
          }
        },
        WORKTREE_ID
      )
    ).toBe(false)
    expect(
      isPullRequestTabVisibleForWorktree(
        { ...baseState, activeWorktreeId: 'repo-1::/tmp/other' },
        WORKTREE_ID
      )
    ).toBe(false)
  })
})
