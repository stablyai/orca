// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const WT = 'wt-1'

beforeEach(() => {
  useAppStore.setState({
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    getKnownWorktreeById: (id: string) =>
      id === WT ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined
  })
})

afterEach(() => {
  // Browser page handles change only through their own writes; carry them across the reset.
  const { remoteBrowserPageHandlesByPageId } = useAppStore.getState()
  useAppStore.setState({ ...useAppStore.getInitialState(), remoteBrowserPageHandlesByPageId }, true)
})

/** The group's tabs by name, a pinned one starred. */
function tabBar(): string[] {
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[WT] ?? []
  return (state.groupsByWorktree[WT]?.[0]?.tabOrder ?? []).map((id) => {
    const tab = tabs.find((candidate) => candidate.id === id)
    return `${tab?.customLabel ?? tab?.label}${tab?.isPinned ? '*' : ''}`
  })
}

function unifiedIdOf(entityId: string): string {
  const tab = useAppStore.getState().unifiedTabsByWorktree[WT]?.find((t) => t.entityId === entityId)
  if (!tab) {
    throw new Error(`no tab for ${entityId}`)
  }
  return tab.id
}

type TabKind = {
  open: (name: string, groupId?: string) => string
  close: (entityId: string) => void
}

const terminal: TabKind = {
  open: (name, groupId) => {
    const { id } = useAppStore.getState().createTab(WT, groupId)
    useAppStore.getState().setTabCustomTitle(id, name)
    return id
  },
  close: (id) => useAppStore.getState().closeTab(id)
}

const editor: TabKind = {
  open: (name, groupId) => {
    const filePath = `/repo/${name}`
    useAppStore
      .getState()
      .openFile(
        { filePath, relativePath: name, worktreeId: WT, language: 'plaintext', mode: 'edit' },
        { targetGroupId: groupId }
      )
    return filePath
  },
  close: (id) => useAppStore.getState().closeFile(id)
}

const browser: TabKind = {
  open: (name, groupId) =>
    useAppStore
      .getState()
      .createBrowserTab(WT, `https://${name}.test/`, { title: name, targetGroupId: groupId }).id,
  close: (id) => useAppStore.getState().closeBrowserTab(id)
}

/** Opens A, B, C, pins A and B, closes the `closed`th, and presses Reopen Closed Tab. */
function closePinnedRunTabAndReopen(kind: TabKind, closed: number): void {
  const ids = ['A', 'B', 'C'].map((name) => kind.open(name))
  useAppStore.getState().pinTab(unifiedIdOf(ids[0]))
  useAppStore.getState().pinTab(unifiedIdOf(ids[1]))
  expect(tabBar()).toEqual(['A*', 'B*', 'C'])
  kind.close(ids[closed])
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
}

it.each([
  ['terminal', terminal],
  ['editor', editor],
  ['browser', browser]
])('reopens a closed pinned %s tab pinned, in its place', (_name, kind) => {
  closePinnedRunTabAndReopen(kind, 0)
  expect(tabBar()).toEqual(['A*', 'B*', 'C'])
})

it('reopens a closed unpinned tab unpinned', () => {
  closePinnedRunTabAndReopen(terminal, 2)
  expect(tabBar()).toEqual(['A*', 'B*', 'C'])
})

it.each([
  ['terminal', terminal],
  ['editor', editor]
])('keeps a reopened pinned %s tab inside a pinned run that shrank', (_name, kind) => {
  const ids = ['A', 'B', 'C'].map((name) => kind.open(name))
  useAppStore.getState().pinTab(unifiedIdOf(ids[0]))
  useAppStore.getState().pinTab(unifiedIdOf(ids[1]))
  kind.close(ids[1])
  useAppStore.getState().unpinTab(unifiedIdOf(ids[0]))
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  expect(tabBar()).toEqual(['B*', 'A', 'C'])
})

it('keeps a reopened unpinned tab out of a pinned run that grew', () => {
  const ids = ['A', 'B', 'C', 'D'].map((name) => terminal.open(name))
  useAppStore.getState().pinTab(unifiedIdOf(ids[0]))
  terminal.close(ids[1])
  useAppStore.getState().pinTab(unifiedIdOf(ids[2]))
  useAppStore.getState().pinTab(unifiedIdOf(ids[3]))
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  expect(tabBar()).toEqual(['A*', 'C*', 'D*', 'B'])
})

it.each([
  ['terminal', terminal],
  ['editor', editor],
  ['browser', browser]
])('reopens a pinned %s tab pinned after its split group closed', (_name, kind) => {
  kind.open('A')
  kind.open('B')
  const leftGroupId = useAppStore.getState().groupsByWorktree[WT]?.[0]?.id ?? ''
  const rightGroupId =
    useAppStore.getState().createEmptySplitGroup(WT, leftGroupId, 'right', { activate: true }) ?? ''
  const splitId = kind.open('C', rightGroupId)
  useAppStore.getState().pinTab(unifiedIdOf(splitId))
  kind.close(splitId)
  expect(useAppStore.getState().groupsByWorktree[WT]?.map(({ id }) => id)).toEqual([leftGroupId])
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  expect(tabBar()).toEqual(['C*', 'A', 'B'])
})

it('leaves an open copy of a file unpinned when its closed pinned split copy reopens there', () => {
  editor.open('A')
  const filePath = editor.open('B')
  const leftGroupId = useAppStore.getState().groupsByWorktree[WT]?.[0]?.id ?? ''
  const rightGroupId =
    useAppStore.getState().createEmptySplitGroup(WT, leftGroupId, 'right', { activate: true }) ?? ''
  editor.open('B', rightGroupId)
  const splitCopy = useAppStore
    .getState()
    .unifiedTabsByWorktree[WT]?.find(
      (tab) => tab.entityId === filePath && tab.groupId === rightGroupId
    )
  useAppStore.getState().pinTab(splitCopy?.id ?? '')
  useAppStore.getState().closeUnifiedTab(splitCopy?.id ?? '')
  expect(useAppStore.getState().groupsByWorktree[WT]?.map(({ id }) => id)).toEqual([leftGroupId])
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  expect(tabBar()).toEqual(['A', 'B'])
})
