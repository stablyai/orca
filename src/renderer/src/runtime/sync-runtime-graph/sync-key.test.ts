import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { graphState } from './graph-state'
import {
  buildRuntimeMobileTabsProjection,
  buildRuntimeMobileUnifiedTabsProjection
} from './mobile-tabs-projection'
import {
  canSkipRuntimeMobileSessionSyncKeyBuild,
  getRuntimeMobileSessionSyncKey,
  runtimeMobileSessionSyncKeysEqual
} from './sync-key'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

function fullTabsSignature(tabsByWorktree: Record<string, TerminalTab[]>): string {
  return Object.entries(tabsByWorktree)
    .map(
      ([worktreeId, tabs]) =>
        `${JSON.stringify(worktreeId)}:${JSON.stringify(
          tabs.map((tab) => ({
            id: tab.id,
            quickCommandLabel: tab.quickCommandLabel,
            aiVaultTitle: tab.aiVaultTitle,
            generatedTitle: tab.generatedTitle,
            customTitle: tab.customTitle,
            launchAgent: tab.launchAgent
          }))
        )}`
    )
    .join(',')
}

function fullUnifiedTabsSignature(unifiedTabsByWorktree: Record<string, Tab[]>): string {
  return Object.entries(unifiedTabsByWorktree)
    .map(
      ([worktreeId, tabs]) =>
        `${JSON.stringify(worktreeId)}:${JSON.stringify(
          tabs.map((tab) => {
            if (tab.contentType !== 'terminal') {
              return tab
            }
            const { label: _label, ...rest } = tab
            void _label
            return rest
          })
        )}`
    )
    .join(',')
}

afterEach(() => {
  graphState.cachedTabsProjection = null
  graphState.cachedUnifiedTabsProjection = null
  vi.restoreAllMocks()
})

describe('runtime mobile session sync key on main-derived terminal titles', () => {
  it('ignores main-derived terminal title writes while still moving on renderer-owned names and structural edits', () => {
    const store = createTestStore()
    const tab1 = makeTab({ id: 'tab-1', worktreeId: 'wt-1', title: 'Terminal 1' })
    const unified1 = makeUnifiedTab({
      id: 'tab-1',
      entityId: 'tab-1',
      groupId: 'g-1',
      worktreeId: 'wt-1',
      label: 'Terminal 1'
    })
    seedStore(store, {
      activeWorktreeId: 'wt-1',
      tabsByWorktree: { 'wt-1': [tab1] },
      unifiedTabsByWorktree: { 'wt-1': [unified1] },
      runtimePaneTitlesByTabId: {}
    })

    let prevState = store.getState()
    let prevKey = getRuntimeMobileSessionSyncKey(prevState, undefined, undefined, false)

    // Pane-only runtime title change skips sync key rebuild completely.
    store.getState().setRuntimePaneTitle('tab-1', 2, 'agent ⠋ step 40', { alsoTabTitle: false })
    let nextState = store.getState()
    expect(canSkipRuntimeMobileSessionSyncKeyBuild(nextState, prevState, false, false)).toBe(true)

    // Main-derived semantic tab + pane + unified label change leaves sync key equal.
    prevState = nextState
    store.getState().setRuntimePaneTitle('tab-1', 1, 'agent ⠋ step 80', { alsoTabTitle: true })
    nextState = store.getState()
    let nextKey = getRuntimeMobileSessionSyncKey(nextState, prevState, prevKey, false)
    expect(runtimeMobileSessionSyncKeysEqual(nextKey, prevKey)).toBe(true)
    expect(nextState.tabsByWorktree['wt-1']![0]!.title).toBe('agent ⠋ step 80')
    expect(nextState.unifiedTabsByWorktree['wt-1']![0]!.label).toBe('agent ⠋ step 80')

    // Renderer-owned custom title MUST move the sync key.
    prevState = nextState
    prevKey = nextKey
    store.setState({
      tabsByWorktree: replaceTabBuckets<TerminalTab>(prevState.tabsByWorktree, [
        ['wt-1', [{ ...prevState.tabsByWorktree['wt-1']![0]!, customTitle: 'Deploy' }]]
      ])
    })
    nextState = store.getState()
    nextKey = getRuntimeMobileSessionSyncKey(nextState, prevState, prevKey, false)
    expect(runtimeMobileSessionSyncKeysEqual(nextKey, prevKey)).toBe(false)

    // Renderer-owned AI Vault title MUST move the sync key.
    prevState = nextState
    prevKey = nextKey
    store.setState({
      tabsByWorktree: replaceTabBuckets<TerminalTab>(prevState.tabsByWorktree, [
        [
          'wt-1',
          [
            {
              ...prevState.tabsByWorktree['wt-1']![0]!,
              aiVaultTitle: { title: 'Fix login race', sessionId: 'sess-1', agent: 'claude' }
            }
          ]
        ]
      ])
    })
    nextState = store.getState()
    nextKey = getRuntimeMobileSessionSyncKey(nextState, prevState, prevKey, false)
    expect(runtimeMobileSessionSyncKeysEqual(nextKey, prevKey)).toBe(false)

    // Unified tab non-title metadata (pin/color) MUST move the sync key.
    prevState = nextState
    prevKey = nextKey
    store.setState({
      unifiedTabsByWorktree: replaceTabBuckets<Tab>(prevState.unifiedTabsByWorktree, [
        ['wt-1', [{ ...prevState.unifiedTabsByWorktree['wt-1']![0]!, isPinned: true }]]
      ])
    })
    nextState = store.getState()
    nextKey = getRuntimeMobileSessionSyncKey(nextState, prevState, prevKey, false)
    expect(runtimeMobileSessionSyncKeysEqual(nextKey, prevKey)).toBe(false)
  })

  it('matches full uncached recompute across addressed, non-addressed, index-key, and structural mutations', () => {
    const wtA = 'wt-a'
    const wtB = 'wt-b'
    const wtIndex = '0'

    let tabs: Record<string, TerminalTab[]> = {
      [wtA]: [makeTab({ id: 't1', worktreeId: wtA, title: 'Terminal 1' })],
      [wtB]: [makeTab({ id: 't2', worktreeId: wtB, title: 'Terminal 1' })]
    }
    let unified: Record<string, Tab[]> = {
      [wtA]: [
        makeUnifiedTab({ id: 't1', entityId: 't1', groupId: 'g-a', worktreeId: wtA, label: 'T1' })
      ],
      [wtB]: [
        makeUnifiedTab({
          id: 'e1',
          entityId: 'file-1',
          groupId: 'g-b',
          worktreeId: wtB,
          contentType: 'editor',
          label: 'README.md'
        })
      ]
    }

    let lastTabsRev = buildRuntimeMobileTabsProjection(tabs)
    let lastTabsFull = fullTabsSignature(tabs)
    let lastUnifiedRev = buildRuntimeMobileUnifiedTabsProjection(unified)
    let lastUnifiedFull = fullUnifiedTabsSignature(unified)

    const assertParity = (
      nextTabs: Record<string, TerminalTab[]>,
      nextUnified: Record<string, Tab[]>
    ): void => {
      const nextTabsRev = buildRuntimeMobileTabsProjection(nextTabs)
      const nextTabsFull = fullTabsSignature(nextTabs)
      expect(nextTabsRev !== lastTabsRev).toBe(nextTabsFull !== lastTabsFull)
      lastTabsRev = nextTabsRev
      lastTabsFull = nextTabsFull

      const nextUnifiedRev = buildRuntimeMobileUnifiedTabsProjection(nextUnified)
      const nextUnifiedFull = fullUnifiedTabsSignature(nextUnified)
      expect(nextUnifiedRev !== lastUnifiedRev).toBe(nextUnifiedFull !== lastUnifiedFull)
      lastUnifiedRev = nextUnifiedRev
      lastUnifiedFull = nextUnifiedFull
    }

    // 1. Addressed terminal title + terminal unified label change -> no revision move.
    tabs = replaceTabBuckets(tabs, [[wtA, [{ ...tabs[wtA]![0]!, title: 'agent ⠋ step 40' }]]])
    unified = replaceTabBuckets(unified, [
      [wtA, [{ ...unified[wtA]![0]!, label: 'agent ⠋ step 40' }]]
    ])
    assertParity(tabs, unified)

    // 2. Addressed non-terminal unified label change -> unified revision moves.
    unified = replaceTabBuckets(unified, [[wtB, [{ ...unified[wtB]![0]!, label: 'CHANGELOG.md' }]]])
    assertParity(tabs, unified)

    // 3. Addressed generatedTitle change -> tabs revision moves.
    tabs = replaceTabBuckets<TerminalTab>(tabs, [
      [wtA, [{ ...tabs[wtA]![0]!, generatedTitle: 'Fix tests' }]]
    ])
    assertParity(tabs, unified)

    // 4. Add index-like key ('0') -> forces full order rebuild, revision moves.
    tabs = replaceTabBuckets(tabs, [[wtIndex, [makeTab({ id: 't0', worktreeId: wtIndex })]]])
    unified = replaceTabBuckets(unified, [
      [wtIndex, [makeUnifiedTab({ id: 't0', entityId: 't0', groupId: 'g-0', worktreeId: wtIndex })]]
    ])
    assertParity(tabs, unified)

    // 5. Delete key via addressed write -> revision moves.
    tabs = replaceTabBuckets(tabs, [[wtB, null]])
    unified = replaceTabBuckets(unified, [[wtB, null]])
    assertParity(tabs, unified)

    // 6. Unannotated object spread with only terminal title change -> no revision move.
    tabs = { ...tabs, [wtA]: [{ ...tabs[wtA]![0]!, title: 'agent ⠙ step 80' }] }
    unified = { ...unified, [wtA]: [{ ...unified[wtA]![0]!, label: 'agent ⠙ step 80' }] }
    assertParity(tabs, unified)

    // 7. Reorder workspace keys -> revision moves.
    tabs = { [wtA]: tabs[wtA]!, [wtIndex]: tabs[wtIndex]! }
    unified = { [wtA]: unified[wtA]!, [wtIndex]: unified[wtIndex]! }
    assertParity(tabs, unified)
  })
})
