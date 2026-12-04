import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { excludeCrossPlacedEditorFiles, getOpenFileIndexes } from './mobile-session-inputs'
import { graphState } from './graph-state'
import { changedWindowWorkspaceViews, commitWindowViewReport } from './window-workspace-views'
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
  }
)
