// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { applyMovedInSessionRehydration } from './window-ownership-move-in-apply'

const WS = 'repo-1::/work/feature'
const initialStore = useAppStore.getState()

const tab = (id: string, groupId: string): Tab => ({
  id,
  entityId: id,
  groupId,
  worktreeId: WS,
  contentType: 'terminal',
  label: id,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})
const tabs = [tab('a1', 'top'), tab('a2', 'top'), tab('b1', 'bottom'), tab('b2', 'bottom')]
const group = (id: string, tabOrder: string[], activeTabId: string): TabGroup => ({
  id,
  worktreeId: WS,
  tabOrder,
  activeTabId,
  recentTabIds: [activeTabId]
})

/** The view the source window saved: second tab in each split, bottom split active. */
const session: WorkspaceSessionState = {
  ...getDefaultWorkspaceSession(),
  tabsByWorktree: {
    [WS]: tabs.map(({ id }) => ({
      id,
      ptyId: null,
      worktreeId: WS,
      title: id,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }))
  },
  unifiedTabs: { [WS]: tabs },
  tabGroups: { [WS]: [group('top', ['a1', 'a2'], 'a2'), group('bottom', ['b1', 'b2'], 'b2')] },
  activeGroupIdByWorktree: { [WS]: 'bottom' }
}

function moveIn(saved = session): void {
  applyMovedInSessionRehydration({
    store: useAppStore,
    isRuntimePartition: false,
    snapshot: { claims: [], ownerByWorkspace: {} },
    entries: [{ identity: `local|${WS}`, workspaceKey: WS }],
    stillOwned: [WS],
    session: saved
  })
}

function shown(): unknown {
  const state = useAppStore.getState()
  return {
    split: state.activeGroupIdByWorktree[WS],
    tabs: (state.groupsByWorktree[WS] ?? []).map((entry) => entry.activeTabId)
  }
}

describe('a workspace that moved into the window showing it', () => {
  beforeEach(() => {
    useAppStore.setState(initialStore, true)
    useAppStore.setState({
      workspaceSessionReady: true,
      activeWorktreeId: WS,
      worktreesByRepo: { 'repo-1': [makeWorktree({ id: WS, repoId: 'repo-1' })] }
    })
  })
  afterEach(() => useAppStore.setState(initialStore, true))

  /** What the window draws before the saved view arrives: first split, first tabs. */
  const drawFirstTabs = (): void =>
    useAppStore.setState({
      unifiedTabsByWorktree: { [WS]: tabs },
      groupsByWorktree: {
        [WS]: [group('top', ['a1', 'a2'], 'a1'), group('bottom', ['b1', 'b2'], 'b1')]
      },
      activeGroupIdByWorktree: { [WS]: 'top' }
    })

  it('shows the tabs and split it had, whether the tabs or the saved view arrive first', () => {
    drawFirstTabs()
    moveIn()
    expect(shown()).toEqual({ split: 'bottom', tabs: ['a2', 'b2'] })

    useAppStore.setState({
      unifiedTabsByWorktree: {},
      groupsByWorktree: {},
      activeGroupIdByWorktree: {}
    })
    moveIn()
    expect(shown()).toEqual({ split: 'bottom', tabs: ['a2', 'b2'] })
  })

  it('takes the unsaved texts without a tab from what is saved now, not from before', () => {
    const draft = (dirtyDraftContent: string) => ({
      filePath: '/work/feature/a.ts',
      relativePath: 'a.ts',
      worktreeId: WS,
      language: 'typescript',
      dirtyDraftContent
    })
    drawFirstTabs()
    useAppStore.setState({ strandedEditorDrafts: { [WS]: [draft('recovered elsewhere')] } })
    moveIn()
    expect(useAppStore.getState().strandedEditorDrafts).toEqual({})

    const file = { ...draft('shown'), strandedDrafts: [draft('waiting')] }
    moveIn({ ...session, openFilesByWorktree: { [WS]: [file] } })
    expect(useAppStore.getState().strandedEditorDrafts).toEqual({ [WS]: [draft('waiting')] })
  })

  it('puts the caret in the pane it was in, once the saved view arrives', () => {
    const [upper, lower] = [
      '5d6c7f1e-0000-4000-8000-000000000001',
      '5d6c7f1e-0000-4000-8000-000000000002'
    ]
    const layout = (activeLeafId: string): TerminalLayoutSnapshot => ({
      root: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', leafId: upper },
        second: { type: 'leaf', leafId: lower }
      },
      activeLeafId,
      expandedLeafId: null
    })
    drawFirstTabs()
    useAppStore.setState({ terminalLayoutsByTabId: { b2: layout(upper) } })
    moveIn({ ...session, terminalLayoutsByTabId: { b2: layout(lower) } })
    expect(useAppStore.getState().terminalLayoutsByTabId.b2?.activeLeafId).toBe(lower)
  })

  it('leaves a tab the user already picked, even when it is the first one again', () => {
    drawFirstTabs()
    useAppStore.getState().activateTab('b2')
    useAppStore.getState().activateTab('b1')
    moveIn()
    expect(shown()).toEqual({ split: 'bottom', tabs: ['a1', 'b1'] })

    drawFirstTabs()
    useAppStore.getState().activateTab('a2')
    moveIn()
    expect(shown()).toEqual({ split: 'top', tabs: ['a2', 'b1'] })
  })
})
