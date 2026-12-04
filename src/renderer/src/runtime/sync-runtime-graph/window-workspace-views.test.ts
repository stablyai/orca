import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { excludeCrossPlacedEditorFiles, getOpenFileIndexes } from './mobile-session-inputs'
import { graphState } from './graph-state'
import { buildMobileSessionTabSnapshots } from './mobile-session-snapshots'
import { changedWindowWorkspaceViews, commitWindowViewReport } from './window-workspace-views'
import { buildActiveSurfacePatch } from '@/store/slices/tabs/tabs-surface'
import { buildEditorSessionData } from '@/lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionPatch } from '@/lib/workspace/persistence/workspace-session-patch'
import type { AppState } from '@/store/types'
import type { TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../shared/workspace-layout/terminal-tab-types'
import type { MobileSessionPublicationInputs } from './types'

const SHARED_THEME = { mode: 'dark' as const, theme: { background: '#000', foreground: '#fff' } }
const EMPTY_DRAFTS = new Map<string, string>()
const EMPTY_AMBIGUOUS = new Set<string>()

function publicationFor(state: AppState): MobileSessionPublicationInputs {
  return {
    browserTabsByWorktree: state.browserTabsByWorktree ?? {},
    openFileIndexes: excludeCrossPlacedEditorFiles(
      getOpenFileIndexes(state.openFiles),
      state.unifiedTabsByWorktree
    ),
    editorDraftVersionByFileId: EMPTY_DRAFTS,
    generatedTitlesEnabled: false,
    terminalTheme: SHARED_THEME
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'changedWindowWorkspaceViews incremental fast path',
  () => {
    const priorOracleEnv = process.env[LAYOUT_CACHE_ORACLE_ENV]

    beforeEach(() => {
      graphState.publishedWindowViews = new Map()
      graphState.windowViewSources = null
      graphState.mainListedWorkspacesMemo = null
      graphState.mobileSessionPublicationSources = null
      graphState.mobileSessionSnapshotCacheByWorktree.clear()
      process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    })

    afterEach(() => {
      if (priorOracleEnv === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = priorOracleEnv
      }
      graphState.publishedWindowViews = new Map()
      graphState.windowViewSources = null
      graphState.mainListedWorkspacesMemo = null
      graphState.mobileSessionPublicationSources = null
      graphState.mobileSessionSnapshotCacheByWorktree.clear()
    })

    it('matches full recompute across workspace-keyed, tab-keyed, removal, and uncommitted retry transitions', () => {
      const store = createTestStore()
      const wt1 = makeWorktree({
        id: `${TEST_REPO.id}::/wt-1`,
        repoId: TEST_REPO.id,
        path: '/wt-1'
      })
      const wt2 = makeWorktree({
        id: `${TEST_REPO.id}::/wt-2`,
        repoId: TEST_REPO.id,
        path: '/wt-2'
      })
      seedStore(store, {
        repos: [TEST_REPO],
        worktreesByRepo: { [TEST_REPO.id]: [wt1, wt2] },
        activeWorktreeId: wt1.id,
        tabsByWorktree: {
          [wt1.id]: [
            {
              id: 'tab-1',
              worktreeId: wt1.id,
              ptyId: null,
              title: 'T1',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ],
          [wt2.id]: [
            {
              id: 'tab-2',
              worktreeId: wt2.id,
              ptyId: null,
              title: 'T2',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 2
            }
          ]
        },
        groupsByWorktree: {
          [wt1.id]: [
            {
              id: 'g1',
              worktreeId: wt1.id,
              activeTabId: 'tab-1',
              tabOrder: ['tab-1'],
              recentTabIds: ['tab-1']
            }
          ],
          [wt2.id]: [
            {
              id: 'g2',
              worktreeId: wt2.id,
              activeTabId: 'tab-2',
              tabOrder: ['tab-2'],
              recentTabIds: ['tab-2']
            }
          ]
        },
        activeGroupIdByWorktree: { [wt1.id]: 'g1', [wt2.id]: 'g2' },
        terminalLayoutsByTabId: {
          'tab-1': {
            root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000001' },
            activeLeafId: '00000000-0000-4000-8000-000000000001',
            expandedLeafId: null
          },
          'tab-2': {
            root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000002' },
            activeLeafId: '00000000-0000-4000-8000-000000000002',
            expandedLeafId: null
          }
        }
      })

      // Initial full pass
      const first = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(first?.sent).toBeDefined()
      expect(Object.keys(first!.views).sort()).toEqual([wt1.id, wt2.id].sort())
      commitWindowViewReport(first)

      // Tab-keyed addressed update (e.g. split / activeLeafId change on tab-1)
      const leafB = '00000000-0000-4000-8000-000000000003'
      store.setState((s) => ({
        terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
          s.terminalLayoutsByTabId,
          [
            [
              'tab-1',
              {
                root: { type: 'leaf', leafId: leafB },
                activeLeafId: leafB,
                expandedLeafId: null
              }
            ]
          ]
        )
      }))
      const second = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(second?.sentDelta).toBeDefined()
      expect(Object.keys(second!.views)).toEqual([wt1.id])
      expect(second!.views[wt1.id]?.focusedLeafByTab?.['tab-1']).toBe(leafB)

      // Uncommitted retry: skip commitWindowViewReport, mutate again, verify retry still reports wt1
      const leafC = '00000000-0000-4000-8000-000000000004'
      store.setState((s) => ({
        terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
          s.terminalLayoutsByTabId,
          [
            [
              'tab-1',
              {
                root: { type: 'leaf', leafId: leafC },
                activeLeafId: leafC,
                expandedLeafId: null
              }
            ]
          ]
        )
      }))
      const retry = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(Object.keys(retry!.views)).toEqual([wt1.id])
      expect(retry!.views[wt1.id]?.focusedLeafByTab?.['tab-1']).toBe(leafC)
      commitWindowViewReport(retry)

      // Workspace removal via addressed records drops publishedWindowViews entry cleanly
      store.setState((s) => ({
        tabsByWorktree: replaceRecordEntries<TerminalTab[]>(s.tabsByWorktree, [[wt2.id, null]]),
        groupsByWorktree: replaceRecordEntries<TabGroup[]>(s.groupsByWorktree, [[wt2.id, null]]),
        activeGroupIdByWorktree: replaceRecordEntries<string>(s.activeGroupIdByWorktree, [
          [wt2.id, null]
        ])
      }))
      const removed = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(removed?.sentDelta?.get(wt2.id)).toBeNull()
      commitWindowViewReport(removed)
      expect(graphState.publishedWindowViews.has(wt2.id)).toBe(false)
      expect(graphState.publishedWindowViews.has(wt1.id)).toBe(true)
    })

    it('keeps incremental delta paths on workspace switches and skips main-owned workspaces in mobile snapshots', () => {
      const store = createTestStore()
      const remoteRepo = {
        ...TEST_REPO,
        id: 'repo-remote',
        executionHostId: 'runtime:env-1' as const
      }
      const wtLocal1 = makeWorktree({
        id: `${TEST_REPO.id}::/wt-1`,
        repoId: TEST_REPO.id,
        path: '/wt-1'
      })
      const wtLocal2 = makeWorktree({
        id: `${TEST_REPO.id}::/wt-2`,
        repoId: TEST_REPO.id,
        path: '/wt-2'
      })
      const wtRemote = makeWorktree({
        id: `${remoteRepo.id}::/wt-r`,
        repoId: remoteRepo.id,
        path: '/wt-r',
        hostId: 'runtime:env-1',
        runtimeOwnerEnvironmentId: 'env-1'
      })
      seedStore(store, {
        repos: [TEST_REPO, remoteRepo],
        worktreesByRepo: {
          [TEST_REPO.id]: [wtLocal1, wtLocal2],
          [remoteRepo.id]: [wtRemote]
        },
        activeWorktreeId: wtLocal1.id,
        tabsByWorktree: {
          [wtLocal1.id]: [
            {
              id: 'tab-l1',
              worktreeId: wtLocal1.id,
              ptyId: null,
              title: 'L1',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ],
          [wtLocal2.id]: [
            {
              id: 'tab-l2',
              worktreeId: wtLocal2.id,
              ptyId: null,
              title: 'L2',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 2
            }
          ],
          [wtRemote.id]: [
            {
              id: 'tab-r1',
              worktreeId: wtRemote.id,
              ptyId: null,
              title: 'R1',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 3
            }
          ]
        },
        groupsByWorktree: {
          [wtLocal1.id]: [
            {
              id: 'g-l1',
              worktreeId: wtLocal1.id,
              activeTabId: 'tab-l1',
              tabOrder: ['tab-l1'],
              recentTabIds: ['tab-l1']
            }
          ],
          [wtLocal2.id]: [
            {
              id: 'g-l2',
              worktreeId: wtLocal2.id,
              activeTabId: 'tab-l2',
              tabOrder: ['tab-l2'],
              recentTabIds: ['tab-l2']
            }
          ],
          [wtRemote.id]: [
            {
              id: 'g-r1',
              worktreeId: wtRemote.id,
              activeTabId: 'tab-r1',
              tabOrder: ['tab-r1'],
              recentTabIds: ['tab-r1']
            }
          ]
        },
        activeGroupIdByWorktree: {
          [wtLocal1.id]: 'g-l1',
          [wtLocal2.id]: 'g-l2',
          [wtRemote.id]: 'g-r1'
        },
        activeTabTypeByWorktree: {
          [wtLocal1.id]: 'terminal',
          [wtLocal2.id]: 'terminal',
          [wtRemote.id]: 'terminal'
        }
      })

      // Initial pass: window views cover local workspaces; mobile snapshots cover only remote workspace.
      const firstViews = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      commitWindowViewReport(firstViews)
      const firstSnaps = buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS)
      expect(firstSnaps.map((s) => s.worktree)).toEqual([wtRemote.id])

      // Workspace switch stays on incremental delta path (no full 1,900-workspace rescan) and passes oracle.
      store.setState({ activeWorktreeId: wtLocal2.id })
      const switchedViews = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(switchedViews?.sentDelta).toBeDefined()
      commitWindowViewReport(switchedViews)
      const switchedSnaps = buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS)
      expect(switchedSnaps.map((s) => s.worktree)).toEqual([wtRemote.id])

      // Removing remote workspace via addressed update drops it from nonMainWorkspaces and returns [].
      store.setState((s) => ({
        tabsByWorktree: replaceRecordEntries<TerminalTab[]>(s.tabsByWorktree, [
          [wtRemote.id, null]
        ]),
        groupsByWorktree: replaceRecordEntries<TabGroup[]>(s.groupsByWorktree, [
          [wtRemote.id, null]
        ]),
        activeGroupIdByWorktree: replaceRecordEntries<string>(s.activeGroupIdByWorktree, [
          [wtRemote.id, null]
        ])
      }))
      const afterRemove = buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS)
      expect(afterRemove).toEqual([])
    })

    it('re-evaluates ownership for both window views and mobile snapshots when active workspace host changes', () => {
      const store = createTestStore()
      const remoteTwinRepo = {
        ...TEST_REPO,
        executionHostId: 'runtime:env-1' as const
      }
      const wtLocal = makeWorktree({
        id: `${TEST_REPO.id}::/wt-local`,
        repoId: TEST_REPO.id,
        path: '/wt-local',
        hostId: 'local'
      })
      const wtTwinId = `${TEST_REPO.id}::/wt-twin`
      const wtTwinLocal = makeWorktree({
        id: wtTwinId,
        repoId: TEST_REPO.id,
        path: '/wt-twin',
        hostId: 'local'
      })
      const wtTwinRemote = makeWorktree({
        id: wtTwinId,
        repoId: TEST_REPO.id,
        path: '/wt-twin',
        hostId: 'runtime:env-1',
        runtimeOwnerEnvironmentId: 'env-1'
      })
      seedStore(store, {
        repos: [TEST_REPO, remoteTwinRepo],
        worktreesByRepo: {
          [TEST_REPO.id]: [wtLocal, wtTwinLocal, wtTwinRemote]
        },
        activeWorktreeId: wtLocal.id,
        activeWorkspaceExecutionHostId: 'local',
        tabsByWorktree: {
          [wtLocal.id]: [
            {
              id: 'tab-local',
              worktreeId: wtLocal.id,
              ptyId: null,
              title: 'Local',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ],
          [wtTwinId]: [
            {
              id: 'tab-twin',
              worktreeId: wtTwinId,
              ptyId: null,
              title: 'Twin',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 2
            }
          ]
        },
        groupsByWorktree: {
          [wtLocal.id]: [
            {
              id: 'g-local',
              worktreeId: wtLocal.id,
              activeTabId: 'tab-local',
              tabOrder: ['tab-local'],
              recentTabIds: ['tab-local']
            }
          ],
          [wtTwinId]: [
            {
              id: 'g-twin',
              worktreeId: wtTwinId,
              activeTabId: 'tab-twin',
              tabOrder: ['tab-twin'],
              recentTabIds: ['tab-twin']
            }
          ]
        },
        activeGroupIdByWorktree: {
          [wtLocal.id]: 'g-local',
          [wtTwinId]: 'g-twin'
        },
        activeTabTypeByWorktree: {
          [wtLocal.id]: 'terminal',
          [wtTwinId]: 'terminal'
        }
      })

      // Baseline: wtTwin is inactive (ambiguous owner), so it belongs to mobile snapshots, not window views.
      const initialViews = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(Object.keys(initialViews!.views)).toEqual([wtLocal.id])
      commitWindowViewReport(initialViews)
      expect(
        buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS).map(
          (s) => s.worktree
        )
      ).toEqual([wtTwinId])

      // Selecting wtTwin on 'local' moves ownership to main on the incremental delta path.
      store.setState({ activeWorktreeId: wtTwinId, activeWorkspaceExecutionHostId: 'local' })
      const toLocalViews = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(toLocalViews?.sentDelta).toBeDefined()
      expect(Object.keys(toLocalViews!.views)).toEqual([wtTwinId])
      commitWindowViewReport(toLocalViews)
      expect(graphState.publishedWindowViews.has(wtTwinId)).toBe(true)
      expect(buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS)).toEqual([])

      // Switching activeWorkspaceExecutionHostId on the active twin to remote moves it back out of main.
      store.setState({ activeWorkspaceExecutionHostId: 'runtime:env-1' })
      const toRemoteViews = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(toRemoteViews?.sentDelta?.get(wtTwinId)).toBeNull()
      commitWindowViewReport(toRemoteViews)
      expect(graphState.publishedWindowViews.has(wtTwinId)).toBe(false)
      expect(
        buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS).map(
          (s) => s.worktree
        )
      ).toEqual([wtTwinId])

      // Switching back to local, then leaving wtTwin re-checks the previous active worktree.
      store.setState({ activeWorkspaceExecutionHostId: 'local' })
      const backToLocal = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(backToLocal?.sentDelta).toBeDefined()
      expect(Object.keys(backToLocal!.views)).toEqual([wtTwinId])
      commitWindowViewReport(backToLocal)
      expect(buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS)).toEqual([])

      store.setState({ activeWorktreeId: wtLocal.id, activeWorkspaceExecutionHostId: 'local' })
      const afterLeave = changedWindowWorkspaceViews(
        store.getState(),
        publicationFor(store.getState()),
        EMPTY_AMBIGUOUS
      )
      expect(afterLeave?.sentDelta?.get(wtTwinId)).toBeNull()
      commitWindowViewReport(afterLeave)
      expect(graphState.publishedWindowViews.has(wtTwinId)).toBe(false)
      expect(
        buildMobileSessionTabSnapshots(store.getState(), true, EMPTY_AMBIGUOUS).map(
          (s) => s.worktree
        )
      ).toEqual([wtTwinId])
    })

    it('preserves unchanged map identities in buildActiveSurfacePatch and avoids cloning unchanged activeTabTypeByWorktree in buildEditorSessionData', () => {
      const store = createTestStore()
      const wt = `${TEST_REPO.id}::/wt-surface`
      seedStore(store, {
        activeWorktreeId: wt,
        tabsByWorktree: {
          [wt]: [
            {
              id: 'tab-1',
              worktreeId: wt,
              ptyId: null,
              title: 'T1',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        unifiedTabsByWorktree: {
          [wt]: [
            {
              id: 'tab-1',
              entityId: 'tab-1',
              groupId: 'g1',
              worktreeId: wt,
              contentType: 'terminal',
              label: 'T1',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        groupsByWorktree: {
          [wt]: [
            {
              id: 'g1',
              worktreeId: wt,
              activeTabId: 'tab-1',
              tabOrder: ['tab-1'],
              recentTabIds: ['tab-1']
            }
          ]
        },
        activeGroupIdByWorktree: { [wt]: 'g1' },
        activeTabIdByWorktree: { [wt]: 'tab-1' },
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: { [wt]: 'terminal', other: 'terminal' }
      })
      const state = store.getState()
      const surfacePatch = buildActiveSurfacePatch(state, wt, 'g1')
      expect(surfacePatch.activeFileIdByWorktree).toBe(state.activeFileIdByWorktree)
      expect(surfacePatch.activeTabTypeByWorktree).toBe(state.activeTabTypeByWorktree)
      expect(surfacePatch.activeBrowserTabIdByWorktree).toBe(state.activeBrowserTabIdByWorktree)
      expect(surfacePatch.activeTabIdByWorktree).toBe(state.activeTabIdByWorktree)

      const editorData = buildEditorSessionData([], {}, {}, {}, state.activeTabTypeByWorktree)
      expect(editorData.activeTabTypeByWorktree).toBe(state.activeTabTypeByWorktree)

      // Drops transient 'editor' entry when no edit file backs it
      const withTransientEditor = buildEditorSessionData(
        [],
        {},
        {},
        { [wt]: 'diff-1' },
        { [wt]: 'editor', other: 'terminal' }
      )
      expect(withTransientEditor.activeTabTypeByWorktree).toEqual({ other: 'terminal' })

      // Patch with only activeTabTypeByWorktree changed does not emit openFilesByWorktree
      const sessionPatch = buildWorkspaceSessionPatch(state, ['activeTabTypeByWorktree'])
      expect(sessionPatch.activeTabTypeByWorktree).toBe(state.activeTabTypeByWorktree)
      expect('openFilesByWorktree' in sessionPatch).toBe(false)
    })
  }
)
