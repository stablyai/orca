// Entering Tasks records the source it shows; that source's first list pass may wake its distro (E9).
import { beforeEach, expect, it } from 'vitest'

import { useAppStore } from '@/store/index'
import { applyWorktreeNavViewEntry } from '@/lib/workspace/activation/worktree-nav-view-history-replay'

beforeEach(() => {
  useAppStore.setState({
    taskOpenAct: { nonce: 0, source: 'github' },
    consumedTaskOpenActNonce: 0,
    taskPageData: {},
    preflightStatus: null
  })
})

const consume = () => useAppStore.getState().consumeTaskOpenAct()

it('spends the pending Tasks entry before an observer can synchronously restore Tasks', () => {
  const previous = useAppStore.getState()
  useAppStore.getState().openTaskPage({ taskSource: 'jira' }, { recordTasksInteraction: false })
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.activeView === 'terminal') {
      useAppStore.setState({ activeView: 'tasks' })
    }
  })
  try {
    useAppStore.setState({ activeView: 'terminal' })
    expect(useAppStore.getState().activeView).toBe('tasks')
    expect(useAppStore.getState().consumeTaskOpenAct()).toBeNull()
  } finally {
    unsubscribe()
    useAppStore.setState(previous, true)
  }
})

it('records the source an opened Tasks shows, once', () => {
  useAppStore.getState().openTaskPage({ taskSource: 'jira' }, { recordTasksInteraction: false })
  expect([consume(), consume()]).toEqual(['jira', null])
})

it('records no entry for a row opened inside Tasks', () => {
  useAppStore
    .getState()
    .openTaskPage({ taskSource: 'jira' }, { recordTasksInteraction: false, inPage: true })
  expect(consume()).toBeNull()
})

it('records the source Back to the Tasks list shows', () => {
  useAppStore.setState({ taskPageData: { taskSource: 'jira' } })
  applyWorktreeNavViewEntry('tasks')
  expect(consume()).toBe('jira')
})

it('records GitHub for a GitLab detail replayed while GitLab is not installed', () => {
  applyWorktreeNavViewEntry({
    kind: 'task-detail',
    source: 'gitlab',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replay only stores the item.
    workItem: { repoId: 'repo-a' } as never,
    sourceContext: undefined
  })
  expect(consume()).toBe('github')
})

it("leaves an entry into GitLab for GitLab's list when the GitHub pass runs first", () => {
  useAppStore.setState({ taskOpenAct: { nonce: 1, source: 'gitlab' } })
  const store = useAppStore.getState()
  expect([store.consumeTaskOpenAct('github'), store.consumeTaskOpenAct('gitlab')]).toEqual([
    null,
    'gitlab'
  ])
})

it.each([
  [
    'another view',
    () => useAppStore.getState().setActiveView('terminal'),
    () => useAppStore.getState().setActiveView('tasks')
  ],
  [
    'Settings',
    () => useAppStore.getState().openSettingsPage(),
    () => useAppStore.getState().closeSettingsPage()
  ]
])(
  'spends an entry left for %s before any list pass, so the return is passive',
  (_label, leave, back) => {
    useAppStore.getState().openTaskPage({ taskSource: 'jira' }, { recordTasksInteraction: false })
    leave()
    back()
    expect(useAppStore.getState().activeView).toBe('tasks')
    expect(consume()).toBeNull()
  }
)
