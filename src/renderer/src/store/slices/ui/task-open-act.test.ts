// Entering Tasks records the source it shows; that source's first list pass may wake its distro (E9).
import { beforeEach, expect, it } from 'vitest'

import { useAppStore } from '@/store/index'
import { applyWorktreeNavViewEntry } from '@/lib/workspace/activation/worktree-nav-view-history-replay'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'

beforeEach(() => {
  useAppStore.setState({
    activeView: 'terminal',
    taskOpenAct: { nonce: 0, source: 'github' },
    consumedTaskOpenActNonce: 0,
    taskPageData: {},
    preflightStatus: null,
    settings: null
  })
})

const consume = () => useAppStore.getState().consumeTaskOpenAct()

it('records the source an opened Tasks shows, once', () => {
  useAppStore.getState().openTaskPage({ taskSource: 'jira' }, { recordTasksInteraction: false })
  expect([consume(), consume()]).toEqual(['jira', null])
})

const open = (taskSource?: 'jira' | 'github') =>
  useAppStore
    .getState()
    .openTaskPage(taskSource ? { taskSource } : {}, { recordTasksInteraction: false })

it.each([
  ['a no-source tap on the default it shows', () => open(), () => open()],
  ['a tap into the source it shows', () => open('jira'), () => open('jira')],
  ['Back to its list', () => open('jira'), () => applyWorktreeNavViewEntry('tasks')]
])(
  'spends a re-entry into the mounted Tasks page, which runs no list pass: %s',
  (_label, enter, reenter) => {
    enter()
    consume()
    reenter()
    expect(consume()).toBeNull()
  }
)

it('keeps a no-source tap that brings the mounted page back to its default source', () => {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/me'), defaultTaskSource: 'jira' }
  })
  open()
  consume()
  open('github')
  consume()
  open()
  expect(consume()).toBe('jira')
})

it('keeps the first of two entries made before the page ran its first pass', () => {
  open('jira')
  open('jira')
  expect(consume()).toBe('jira')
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

it('keeps the entry a Back/Forward replay of Tasks records from another view', () => {
  useAppStore.setState({ activeView: 'terminal', taskPageData: { taskSource: 'jira' } })
  applyWorktreeNavViewEntry('tasks')
  expect(useAppStore.getState().activeView).toBe('tasks')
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

it.each([
  ['passively', () => useAppStore.getState().setActiveView('tasks'), null],
  ['with a new entry', () => open('github'), 'github']
])(
  'spends only the entry left behind when an observer returns to Tasks mid-write %s',
  (_label, back, expected) => {
    open('jira')
    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.activeView === 'terminal') {
        unsubscribe()
        back()
      }
    })
    useAppStore.getState().setActiveView('terminal')
    expect(useAppStore.getState().activeView).toBe('tasks')
    expect(consume()).toBe(expected)
  }
)

it("ends a GitHub item's open when Tasks is left before its dialog spent it", () => {
  useAppStore.setState({ consumedGitHubOpenAct: 0 })
  useAppStore.getState().openTaskPage(
    {
      taskSource: 'github',
      openGitHubWorkItem: {
        id: 'issue-7',
        type: 'issue',
        number: 7,
        title: 'Seven',
        state: 'open',
        url: 'https://github.com/o/r/issues/7',
        labels: [],
        updatedAt: '2026-01-01T00:00:00Z',
        author: null,
        repoId: 'repo-a'
      }
    },
    { recordTasksInteraction: false }
  )
  const act = useAppStore.getState().taskPageData.openGitHubOpenAct?.act
  expect(act).toBeGreaterThan(0)
  useAppStore.getState().setActiveView('terminal')
  expect(useAppStore.getState().consumeGitHubOpenAct(act!)).toBe(false)
})
