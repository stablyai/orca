import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  isPersonWorkspaceKey,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { AppState } from '@/store/types'
import type { DetectedWorktreeListResult, Worktree } from '../../../../shared/worktree/types'
import { getMobileSessionWorktreeIds, graphState } from './graph-state'
import { excludeCrossPlacedEditorFiles, getOpenFileIndexes } from './mobile-session-inputs'
import { mobileSessionPublicationInputs } from './mobile-session-publication-inputs'
import { resolveNonMainMobileWorkspaces } from './main-listed-mobile-workspaces'
import { changedWindowWorkspaceViews, commitWindowViewReport } from './window-workspace-views'
import { collectLiveUnmountedTerminalTabs } from './parked-terminal-tab-candidates'
import { mulberry32 } from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'

function resetGraphState(): void {
  graphState.publishedWindowViews = new Map()
  graphState.windowViewSources = null
  graphState.mainListedWorkspacesMemo = null
  graphState.mobileSessionPublicationSources = null
  graphState.mobileSessionSnapshotCacheByWorktree.clear()
  graphState.cachedMobileSessionWorktreeIds = null
  graphState.cachedOpenFileIndexesSource = null
  graphState.cachedOpenFileIndexes = null
}

function fullMobileWorktreeIds(state: AppState): string[] {
  return [
    ...new Set([
      ...ownWorkspaceKeys(state.tabsByWorktree),
      ...ownWorkspaceKeys(state.groupsByWorktree),
      ...ownWorkspaceKeys(state.unifiedTabsByWorktree),
      ...ownWorkspaceKeys(state.browserTabsByWorktree ?? {}),
      ...state.openFiles
        .map((file) => file.worktreeId)
        .filter((worktreeId) => !isPersonWorkspaceKey(worktreeId))
    ])
  ].sort()
}

describe('incremental runtime-graph collections parity', () => {
  const priorOracleEnv = process.env[LAYOUT_CACHE_ORACLE_ENV]

  beforeEach(() => {
    resetGraphState()
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
  })

  afterEach(() => {
    if (priorOracleEnv === undefined) {
      delete process.env[LAYOUT_CACHE_ORACLE_ENV]
    } else {
      process.env[LAYOUT_CACHE_ORACLE_ENV] = priorOracleEnv
    }
    resetGraphState()
  })

  it('keeps getMobileSessionWorktreeIds exact across addressed adds, deletes, and surviving keys', () => {
    const store = createTestStore()
    const personKey = personWorkspaceKey({
      folderWorkspaceId: 'home',
      botId: 'bot-1',
      accountId: 'acct-1'
    })
    seedStore(store, {
      tabsByWorktree: { 'wt-1': [makeTab({ id: 't1', worktreeId: 'wt-1' })] },
      groupsByWorktree: { 'wt-1': [] },
      unifiedTabsByWorktree: { 'wt-2': [] },
      browserTabsByWorktree: {}
    })
    const assertIds = () => {
      const s = store.getState()
      expect([...getMobileSessionWorktreeIds(s, s.browserTabsByWorktree)].sort()).toEqual(
        fullMobileWorktreeIds(s)
      )
    }
    assertIds()

    // Add wt-3 and a person key (which must be excluded).
    store.setState((s) => ({
      tabsByWorktree: replaceRecordEntries(s.tabsByWorktree, [
        ['wt-3', [makeTab({ id: 't3', worktreeId: 'wt-3' })]],
        [personKey, [makeTab({ id: 'tp', worktreeId: personKey })]]
      ])
    }))
    assertIds()

    // Delete wt-1 from tabsByWorktree while it still survives in groupsByWorktree.
    store.setState((s) => ({
      tabsByWorktree: replaceRecordEntries<AppState['tabsByWorktree'][string]>(s.tabsByWorktree, [
        ['wt-1', null]
      ])
    }))
    assertIds()

    // Now delete wt-1 from groupsByWorktree too; wt-1 must drop out.
    store.setState((s) => ({
      groupsByWorktree: replaceRecordEntries<AppState['groupsByWorktree'][string]>(
        s.groupsByWorktree,
        [['wt-1', null]]
      )
    }))
    assertIds()
  })

  it('reuses excludeCrossPlacedEditorFiles across terminal-only writes and tracks editor moves', () => {
    const openFiles: AppState['openFiles'] = [
      {
        id: 'file-1',
        filePath: '/wt-1/a.ts',
        relativePath: 'a.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        isDirty: false,
        mode: 'edit'
      }
    ]
    const indexes = getOpenFileIndexes(openFiles)
    let unifiedTabs: AppState['unifiedTabsByWorktree'] = {
      'wt-1': [
        makeUnifiedTab({ id: 'u-term-1', entityId: 'term-1', worktreeId: 'wt-1', groupId: 'g-1' })
      ],
      'wt-2': [
        makeUnifiedTab({
          id: 'u-ed-1',
          entityId: 'file-1',
          contentType: 'editor',
          worktreeId: 'wt-2',
          groupId: 'g-2'
        })
      ]
    }
    const first = excludeCrossPlacedEditorFiles(indexes, unifiedTabs)
    expect(first.byWorktreeAndId.get('wt-1')?.has('file-1')).toBe(false)
    expect(first.crossPlacedWorkspaces.has('wt-2')).toBe(true)

    // Terminal-only edit in wt-1 keeps exact projection object identity.
    unifiedTabs = replaceRecordEntries(unifiedTabs, [
      [
        'wt-1',
        [
          makeUnifiedTab({
            id: 'u-term-1',
            entityId: 'term-1',
            worktreeId: 'wt-1',
            groupId: 'g-1',
            label: 'renamed'
          })
        ]
      ]
    ])
    expect(excludeCrossPlacedEditorFiles(indexes, unifiedTabs)).toBe(first)

    // Closing the cross-placed editor tab in wt-2 restores file-1 in wt-1.
    unifiedTabs = replaceRecordEntries<AppState['unifiedTabsByWorktree'][string]>(unifiedTabs, [
      ['wt-2', []]
    ])
    const afterClose = excludeCrossPlacedEditorFiles(indexes, unifiedTabs)
    expect(afterClose.byWorktreeAndId.get('wt-1')?.has('file-1')).toBe(true)
    expect(afterClose.crossPlacedWorkspaces.size).toBe(0)
  })

  it('keeps collectLiveUnmountedTerminalTabs in full-recompute order across seeded tab and layout writes', () => {
    const worktrees = ['wt-1', 'wt-2', 'wt-3', 'wt-4']
    const tabIds = ['tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5']
    const ptys = ['pty-1', 'pty-2', 'pty-3', 'pty-4']
    // Full recompute: unique own-workspace tabs in workspace/tab order that hold a live PTY.
    const fullOrder = (
      tabsByWorktree: AppState['tabsByWorktree'],
      layouts: AppState['terminalLayoutsByTabId'],
      live: ReadonlySet<string>
    ): string[] => {
      const ordered = ownWorkspaceKeys(tabsByWorktree).flatMap((worktreeId) =>
        tabsByWorktree[worktreeId].map((tab) => tab.id)
      )
      return ordered.filter(
        (tabId) =>
          ordered.indexOf(tabId) === ordered.lastIndexOf(tabId) &&
          Object.values(layouts[tabId]?.ptyIdsByLeafId ?? {}).some((ptyId) => live.has(ptyId))
      )
    }
    for (let seed = 1; seed <= 200; seed++) {
      const random = mulberry32(seed)
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
      const genTabs = (worktreeId: string) =>
        Array.from({ length: Math.floor(random() * 3) }, () =>
          makeTab({ id: pick(tabIds), worktreeId })
        )
      const genLayout = () => ({
        root: null,
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: Object.fromEntries(
          Array.from({ length: Math.floor(random() * 3) }, (_, i) => [`leaf-${i}`, pick(ptys)])
        )
      })
      let tabsByWorktree: AppState['tabsByWorktree'] = Object.fromEntries(
        worktrees.map((worktreeId) => [worktreeId, genTabs(worktreeId)])
      )
      let layouts: AppState['terminalLayoutsByTabId'] = {}
      for (let step = 0; step < 40; step++) {
        const remove = random() < 0.2
        switch (Math.floor(random() * 4)) {
          case 0: {
            const worktreeId = pick(worktrees)
            tabsByWorktree = replaceRecordEntries<AppState['tabsByWorktree'][string]>(
              tabsByWorktree,
              [[worktreeId, remove ? null : genTabs(worktreeId)]]
            )
            break
          }
          case 1:
            layouts = replaceRecordEntries<AppState['terminalLayoutsByTabId'][string]>(layouts, [
              [pick(tabIds), remove ? null : genLayout()]
            ])
            break
          case 2:
            tabsByWorktree = { ...tabsByWorktree }
            break
          default:
            layouts = { ...layouts }
        }
        const live = new Set(ptys.filter(() => random() < 0.6))
        const actual = collectLiveUnmountedTerminalTabs(
          { tabsByWorktree, terminalLayoutsByTabId: layouts },
          live,
          [],
          new Set()
        ).map((entry) => entry.tab.id)
        const where = { seed, step }
        expect({ where, tabs: actual }).toEqual({
          where,
          tabs: fullOrder(tabsByWorktree, layouts, live)
        })
      }
    }
  })

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'keeps changedWindowWorkspaceViews and resolveNonMainMobileWorkspaces incremental on activity bumps',
    () => {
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
      const detectedFor = (wt: Worktree): DetectedWorktreeListResult => ({
        repoId: TEST_REPO.id,
        authoritative: true,
        source: 'git',
        worktrees: [{ ...wt, ownership: 'orca-managed', selectedCheckout: true, visible: true }]
      })
      seedStore(store, {
        repos: [TEST_REPO],
        worktreesByRepo: { [TEST_REPO.id]: [wt1, wt2] },
        detectedWorktreesByRepo: { [TEST_REPO.id]: detectedFor(wt1) },
        tabsByWorktree: {
          [wt1.id]: [makeTab({ id: 't1', worktreeId: wt1.id })],
          [wt2.id]: [makeTab({ id: 't2', worktreeId: wt2.id })]
        },
        groupsByWorktree: {
          [wt1.id]: [{ id: 'g1', worktreeId: wt1.id, activeTabId: 't1', tabOrder: ['t1'] }],
          [wt2.id]: [{ id: 'g2', worktreeId: wt2.id, activeTabId: 't2', tabOrder: ['t2'] }]
        },
        activeGroupIdByWorktree: { [wt1.id]: 'g1', [wt2.id]: 'g2' },
        terminalLayoutsByTabId: {
          t1: { root: null, activeLeafId: 'leaf-1', expandedLeafId: null, ptyIdsByLeafId: {} }
        }
      })

      const s1 = store.getState()
      const pub1 = mobileSessionPublicationInputs(s1, false)
      graphState.mobileSessionPublicationSources = {
        state: s1,
        publication: pub1,
        ambiguousTerminalTabIds: new Set()
      }
      resolveNonMainMobileWorkspaces(s1, pub1.browserTabsByWorktree)
      const memoAfterInitial = graphState.mainListedWorkspacesMemo
      const initialReport = changedWindowWorkspaceViews(s1, pub1, new Set())
      commitWindowViewReport(initialReport)

      // Metadata-only activity bump + addressed layout update on t1: must stay on incremental delta path.
      store.setState((s) => ({
        detectedWorktreesByRepo: {
          [TEST_REPO.id]: detectedFor({ ...wt1, lastActivityAt: 9999 })
        },
        terminalLayoutsByTabId: replaceRecordEntries<AppState['terminalLayoutsByTabId'][string]>(
          s.terminalLayoutsByTabId,
          [['t1', { root: null, activeLeafId: 'leaf-2', expandedLeafId: null, ptyIdsByLeafId: {} }]]
        )
      }))

      const s2 = store.getState()
      const pub2 = mobileSessionPublicationInputs(s2, false)
      resolveNonMainMobileWorkspaces(s2, pub2.browserTabsByWorktree)
      // Reused the existing incremental memo rather than rebuilding from scratch.
      expect(graphState.mainListedWorkspacesMemo).toBe(memoAfterInitial)

      const deltaReport = changedWindowWorkspaceViews(s2, pub2, new Set())
      expect(deltaReport?.sentDelta).toBeDefined()
      expect(deltaReport?.sent).toBeUndefined()
      expect(Object.keys(deltaReport?.views ?? {})).toEqual([wt1.id])
      expect(deltaReport?.views[wt1.id]?.focusedLeafByTab?.t1).toBe('leaf-2')
      commitWindowViewReport(deltaReport)
    }
  )
})
