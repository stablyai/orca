// Perf contract (PR #63447 scale audit, layout-model #2): addressedDirtyViewWorkspaces alternated
// prev and current tabsByWorktree lookups per changed tab id on the shared owner index, causing K
// backward full-resync scans across all workspaces on mixed frames. Resolving all changed ids
// against prev then all against current bounds transitions to O(1) independent of K.

import { describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  linkRecordWrite,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import type * as ChangeReads from '@/store/record-transitions/keyed-record-change-reads'
import { getTerminalTabOwnerWorktreeIds } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { NativeChatLaunchDraft } from '@/lib/agent-session/launch/prompt/native-chat-launch-prompt'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { addressedDirtyViewWorkspaces } from './window-workspace-view-dirty'
import { excludeCrossPlacedEditorFiles, getOpenFileIndexes } from './mobile-session-inputs'
import type { MobileSessionPublicationInputs } from './types'

const counts = vi.hoisted(() => ({ transitions: 0, fullResyncs: 0 }))

vi.mock('@/store/record-transitions/keyed-record-change-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof ChangeReads>()
  return {
    ...actual,
    readTabMapChanges: (...args: Parameters<typeof actual.readTabMapChanges>) => {
      counts.transitions++
      const result = actual.readTabMapChanges(...args)
      if (result?.kind === 'full-resync') {
        counts.fullResyncs++
      }
      return result
    }
  }
})

const SHARED_THEME = { mode: 'dark' as const, theme: { background: '#000', foreground: '#fff' } }
const EMPTY_DRAFTS = new Map<string, string>()
const EMPTY_AMBIGUOUS = new Set<string>()
const WORKSPACE_COUNT = 200
const CHANGED_LAYOUT_TABS = 20
const CHANGED_DRAFT_TABS = 5

const wsId = (i: number): string => `repo-1::/fleet/w${i}`
const tabId = (i: number): string => `tab-${i}`

function makeTab(worktreeId: string, id: string): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makePublication(
  state: ReturnType<ReturnType<typeof createTestStore>['getState']>
): MobileSessionPublicationInputs {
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

function buildMixedFrame() {
  const store = createTestStore()
  const prevTabsByWorktree: Record<string, TerminalTab[]> = {}
  const prevLayouts: Record<
    string,
    {
      root: { type: 'leaf'; leafId: string }
      activeLeafId: string
      expandedLeafId: null
      ptyIdsByLeafId: Record<string, string>
    }
  > = {}
  for (let i = 0; i < WORKSPACE_COUNT; i++) {
    const wt = wsId(i)
    const id = tabId(i)
    prevTabsByWorktree[wt] = [makeTab(wt, id)]
    prevLayouts[id] = {
      root: { type: 'leaf', leafId: `leaf-${i}` },
      activeLeafId: `leaf-${i}`,
      expandedLeafId: null,
      ptyIdsByLeafId: { [`leaf-${i}`]: `pty-${id}` }
    }
  }
  const prevDrafts: Record<string, NativeChatLaunchDraft> = {}
  store.setState({
    tabsByWorktree: prevTabsByWorktree,
    terminalLayoutsByTabId: prevLayouts,
    nativeChatLaunchDraftByTabId: prevDrafts
  })
  const prevState = store.getState()
  const prevPub = makePublication(prevState)

  // Move tab-0 from ws-0 to ws-1 so both prev and current owners must appear in dirty.
  const nextTabsByWorktree = replaceTabBuckets(prevTabsByWorktree, [
    [wsId(0), []],
    [wsId(1), [makeTab(wsId(1), tabId(1)), makeTab(wsId(1), tabId(0))]]
  ])

  const nextLayouts = { ...prevLayouts }
  const layoutChangedIds: string[] = []
  for (let i = 0; i < CHANGED_LAYOUT_TABS; i++) {
    const id = tabId(i)
    layoutChangedIds.push(id)
    nextLayouts[id] = {
      ...prevLayouts[id]!,
      expandedLeafId: null
    }
  }
  linkRecordWrite(nextLayouts, prevLayouts, layoutChangedIds)

  const nextDrafts = { ...prevDrafts }
  const draftChangedIds: string[] = []
  for (let i = CHANGED_LAYOUT_TABS; i < CHANGED_LAYOUT_TABS + CHANGED_DRAFT_TABS; i++) {
    const id = tabId(i)
    draftChangedIds.push(id)
    nextDrafts[id] = {
      tabId: id,
      agent: 'claude',
      text: 'draft',
      createdAt: 1,
      resolved: false
    }
  }
  linkRecordWrite(nextDrafts, prevDrafts, draftChangedIds)

  store.setState({
    tabsByWorktree: nextTabsByWorktree,
    terminalLayoutsByTabId: nextLayouts,
    nativeChatLaunchDraftByTabId: nextDrafts
  })
  const nextState = store.getState()
  const nextPub = makePublication(nextState)

  const expectedDirty = new Set<string>()
  for (let i = 0; i < CHANGED_LAYOUT_TABS + CHANGED_DRAFT_TABS; i++) {
    expectedDirty.add(wsId(i))
  }
  return { prevState, prevPub, nextState, nextPub, expectedDirty }
}

describe('addressedDirtyViewWorkspaces mixed-frame scale contract (layout-model #2)', () => {
  it('resolves all changed tab ids against prev then current without per-tab full resyncs', () => {
    const { prevState, prevPub, nextState, nextPub, expectedDirty } = buildMixedFrame()

    // Case 1: shared index starts at prev (typical frame order) -> 0 full resyncs, 1 forward addressed transition.
    getTerminalTabOwnerWorktreeIds(prevState.tabsByWorktree, tabId(0))
    counts.transitions = 0
    counts.fullResyncs = 0
    const dirtyFromPrev = addressedDirtyViewWorkspaces(
      prevState,
      prevPub,
      EMPTY_AMBIGUOUS,
      nextState,
      nextPub,
      EMPTY_AMBIGUOUS
    )
    expect(dirtyFromPrev).toEqual(expectedDirty)
    expect(counts.fullResyncs).toBe(0)
    expect(counts.transitions).toBe(1)

    // Case 2: shared index already at current -> at most 1 backward resync + 1 forward transition, never K=25.
    getTerminalTabOwnerWorktreeIds(nextState.tabsByWorktree, tabId(0))
    counts.transitions = 0
    counts.fullResyncs = 0
    const dirtyFromCurrent = addressedDirtyViewWorkspaces(
      prevState,
      prevPub,
      EMPTY_AMBIGUOUS,
      nextState,
      nextPub,
      EMPTY_AMBIGUOUS
    )
    expect(dirtyFromCurrent).toEqual(expectedDirty)
    expect(counts.fullResyncs).toBe(1)
    expect(counts.transitions).toBe(2)
  })
})
