// @vitest-environment happy-dom
import type * as DialogModule from 'radix-ui/dialog'
import type * as LazyModule from '@/app-shell/startup/lazy-with-retry'
import { flushSync } from 'react-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as botGroups from '@/lib/bot-group-list'
import * as pluginCommands from '@/lib/plugins/commands/plugin-command-board-alias'
import { emitCmdJRowIndexJump } from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '../../../../shared/window-ownership/window-ownership-contracts'
import { useAppStore } from '@/store'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import {
  makeGroup,
  makeWorktree,
  makeRepo,
  makeRecentTabState,
  makeUnifiedTab
} from './worktree-jump-palette-test-fixtures'

let chunk: PromiseWithResolvers<void>
let linger: true | undefined

// happy-dom has no exit animations. Keep the real dialog mounted through its closing state.
vi.mock('radix-ui/dialog', async (importOriginal) => {
  const dialog = await importOriginal<typeof DialogModule>()
  return {
    ...dialog,
    Portal: (props: React.ComponentProps<typeof dialog.Portal>) => (
      <dialog.Portal {...props} forceMount={linger ?? props.forceMount} />
    )
  }
})

// Hold the import boundary, keeping the real metadata, ranking, cmdk, and selection actions.
vi.mock('@/app-shell/startup/lazy-with-retry', async (importOriginal) => {
  const api = await importOriginal<typeof LazyModule>()
  return {
    ...api,
    loadLazyWithRetry: (
      factory: Parameters<typeof api.loadLazyWithRetry>[0],
      options: LazyModule.LazyWithRetryOptions
    ) => {
      const attempt = chunk
      return api.loadLazyWithRetry(() => attempt.promise.then(factory), options)
    }
  }
})

const initialState = useAppStore.getState()

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(botGroups, 'useBotGroups').mockReturnValue([])
  linger = undefined
  chunk = Promise.withResolvers<void>()
  useAppStore.setState({
    activeModal: 'worktree-palette',
    activeWorktreeId: 'wt-alpha',
    settings: {
      ...getDefaultSettings('/tmp'),
      botsEnabled: false,
      visibleTaskProviders: ['github']
    },
    fetchWorkItems: async () => [],
    repos: [makeRepo()],
    worktreesByRepo: {
      'repo-1': [makeWorktree('wt-alpha', 'Alpha'), makeWorktree('wt-beta', 'Beta')]
    },
    groupsByWorktree: { 'wt-alpha': [makeGroup('wt-alpha', [])] },
    showSleepingWorkspaces: true
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  useAppStore.setState(initialState, true)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function search(query: string) {
  render(<WorktreeJumpPalette />)
  const input = screen.getByRole('combobox')
  fireEvent.change(input, { target: { value: query } })
  return input
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function failSettings() {
  await act(async () => chunk.reject(new Error('import failed')))
  await advance(800)
}

function retrySettings() {
  chunk = Promise.withResolvers<void>()
  fireEvent.click(screen.getByRole('button', { name: 'Retry settings' }))
}

async function resolveSettings() {
  await act(async () => {
    chunk.resolve()
    await vi.dynamicImportSettled()
  })
}

function selected() {
  return document.querySelector('[cmdk-item][aria-selected="true"]')?.getAttribute('data-value')
}

it('waits for the ranked Settings result instead of opening a new terminal', async () => {
  const input = search('terminal')
  await advance(100)
  expect(screen.queryByRole('option')).toBeNull()
  expect(screen.getByRole('listbox').getAttribute('aria-busy')).toBe('true')
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
  fireEvent.keyDown(input, { key: 'Enter', repeat: true })
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  await resolveSettings()
  expect(useAppStore.getState().settingsNavigationTarget).toEqual({
    pane: 'agents',
    repoId: null,
    sectionId: 'agents-default-surface'
  })
})

it('clearing a stalled search immediately activates the first recent, never a deferred action', async () => {
  const input = openRecents()
  fireEvent.change(input, { target: { value: 'terminal' } })
  await advance(200)
  act(() => {
    // Dispatch Enter in the urgent commit, before React runs deferred work.
    flushSync(() => fireEvent.change(input, { target: { value: '' } }))
    expect(document.querySelector('[data-value="__create_worktree__"]')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
  })
  expect(useAppStore.getState().activeTabId).toBe('term-alpha')
})

it('waits only for queries the Settings ranker accepts', async () => {
  const input = search('a')
  await advance(200)
  expect(screen.getAllByRole('option').some((row) => row.textContent?.includes('Alpha'))).toBe(true)
  for (const value of [' Ａ ', '界'.repeat(683), 'a.b.c.d.e.f.g.h.i.j.k.l.m.n.o.p.q']) {
    fireEvent.change(input, { target: { value } })
    expect(screen.queryByText('Loading settings…')).toBeNull()
  }
  fireEvent.change(input, { target: { value: '设' } })
  expect(screen.getByText('Loading settings…')).toBeTruthy()
  expect(screen.queryByRole('option')).toBeNull()
})

it('leaves navigation and the active descendant to cmdk on the complete list', async () => {
  const input = search('terminal')
  await advance(100)
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  fireEvent.keyDown(input, { key: 'ArrowDown', metaKey: true })
  expect(screen.queryByRole('option')).toBeNull()
  await resolveSettings()
  expect(selected()).toBe('settings:agents:agents-default-surface')

  const rows = screen
    .getAllByRole('option')
    .filter((row) => row.getAttribute('aria-disabled') !== 'true')
  function move(key: string, index: number, metaKey = false) {
    fireEvent.keyDown(input, { key, metaKey })
    const row = rows.at(index)!
    expect(row.getAttribute('aria-selected')).toBe('true')
    expect(input.getAttribute('aria-activedescendant')).toBe(row.id)
  }
  move('ArrowDown', 1)
  move('ArrowDown', -1, true)
  move('ArrowUp', -2)
  move('ArrowUp', 0, true)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(useAppStore.getState().settingsNavigationTarget?.sectionId).toBe('agents-default-surface')
})

it('reveals synchronously for a key after the import but before paint', async () => {
  const input = search('theme')
  await resolveSettings()
  expect(screen.queryByRole('option')).toBeNull()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(useAppStore.getState().settingsNavigationTarget?.pane).toBe('appearance')
})

it.each(['edit', 'reopen', 'same-batch reopen', 'composition', 'blur', 'window blur', 'Escape'])(
  'discards pending input on %s',
  async (reason) => {
    const input = search('theme')
    fireEvent.keyDown(input, { key: 'Enter' })
    if (reason === 'edit') {
      fireEvent.change(input, { target: { value: 'browser' } })
      fireEvent.change(input, { target: { value: 'theme' } })
    } else if (reason === 'reopen') {
      act(() => useAppStore.setState({ activeModal: 'none' }))
      act(() =>
        useAppStore.setState({ activeModal: 'worktree-palette', modalData: { query: 'theme' } })
      )
    } else if (reason === 'same-batch reopen') {
      act(() => {
        useAppStore.getState().closeModal()
        useAppStore.getState().openModal('worktree-palette', { query: 'theme' })
      })
    } else if (reason === 'composition') {
      fireEvent.compositionStart(input)
    } else if (reason === 'blur') {
      fireEvent.blur(input)
    } else if (reason === 'window blur') {
      window.dispatchEvent(new Event('blur'))
    } else {
      fireEvent.keyDown(input, { key: 'Escape' })
    }
    await resolveSettings()
    expect(useAppStore.getState().settingsNavigationTarget).toBeNull()
    if (reason !== 'Escape') {
      expect(selected()).toBe('settings:appearance')
    }
  }
)

it('resets the explicit choice and seed when close and reopen share a commit', async () => {
  const seed = { query: 'terminal' }
  useAppStore.getState().openModal('worktree-palette', seed)
  const input = search('browser')
  await failSettings()
  retrySettings()
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(selected()).toBe('__create_worktree__')
  act(() => {
    useAppStore.getState().closeModal()
    useAppStore.getState().openModal('worktree-palette', seed)
  })
  expect(screen.getByDisplayValue('terminal')).toBeTruthy()
  expect(selected()).toBe('quick-action:new-terminal-tab')
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  await resolveSettings()
  expect(useAppStore.getState().settingsNavigationTarget?.sectionId).toBe('agents-default-surface')
})

it('synchronizes the active descendant on the remounted dialog during the close linger', async () => {
  const input = search('theme')
  await advance(100)
  await resolveSettings()
  act(() => useAppStore.getState().closeModal())
  await advance(220)
  act(() => useAppStore.getState().openModal('worktree-palette', { query: 'theme' }))
  const reopened = screen.getByRole('combobox')
  expect(reopened).not.toBe(input)
  const row = document.querySelector('[cmdk-item][aria-selected="true"]')!
  expect(row.getAttribute('data-value')).toBe('settings:appearance')
  for (const element of [reopened, screen.getByRole('listbox')]) {
    expect(element.getAttribute('aria-activedescendant')).toBe(row.id)
  }
})

it('ignores a key on the still-mounted closing dialog even on an immediate reopen', async () => {
  linger = true
  const input = search('theme')
  act(() => useAppStore.setState({ activeModal: 'none' }))
  expect(input.isConnected).toBe(true)
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
  act(() =>
    useAppStore.setState({ activeModal: 'worktree-palette', modalData: { query: 'theme' } })
  )
  await resolveSettings()
  await advance(100)
  expect(selected()).toBe('settings:appearance')
  expect(useAppStore.getState().settingsNavigationTarget).toBeNull()
})

it('retains and reveals a keyboard choice when Retry pushes it beyond the section cap', async () => {
  const repos = Array.from({ length: 53 }, (_, i) => ({
    ...makeRepo(),
    id: `repo-${i}`,
    path: `/tmp/${i}`,
    displayName: `Demo ${i}`
  }))
  useAppStore.setState({ repos })
  vi.spyOn(pluginCommands, 'useRunnablePluginCommands').mockReturnValue(
    ['one', 'two'].map((id) => ({
      id,
      pluginKey: 'demo',
      pluginName: 'Demo',
      title: `Project Settings ${id}`,
      context: 'global',
      handler: { type: 'worker' },
      keybindings: []
    }))
  )
  const input = search('project settings')
  await failSettings()
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(selected()).toBe('quick-action:plugin:demo/two')
  const row = screen.getAllByRole('option')[1]!
  const reveal = vi.spyOn(row, 'scrollIntoView')
  retrySettings()
  expect(selected()).toBe('quick-action:plugin:demo/two')
  await resolveSettings()
  expect(screen.getAllByRole('option')[49]).toBe(row)
  expect(selected()).toBe('quick-action:plugin:demo/two')
  expect(reveal).toHaveBeenCalledWith({ block: 'nearest' })
})

it('preserves a hovered action when Retry changes the ranked default', async () => {
  search('browser')
  await failSettings()
  const split = document.querySelector('[data-value="quick-action:new-browser-tab-split-right"]')!
  fireEvent.pointerMove(split, { clientX: 42, clientY: 32 })
  retrySettings()
  await resolveSettings()
  expect(selected()).toBe('quick-action:new-browser-tab-split-right')
})

function seedTask() {
  useAppStore.setState({
    fetchWorkItems: async () => [
      {
        type: 'issue',
        id: 'issue-42',
        number: 42,
        title: 'Terminal defaults',
        url: 'https://github.com/demo/repo/issues/42',
        repoId: 'repo-1',
        state: 'open',
        author: null,
        labels: [],
        updatedAt: '2026-01-01T00:00:00Z'
      }
    ]
  })
}

it('retains the hovered implicit task when Settings retries after a late response', async () => {
  seedTask()
  const fetchWorkItems = useAppStore.getState().fetchWorkItems
  const gate = Promise.withResolvers<void>()
  useAppStore.setState({
    fetchWorkItems: async (...args) => {
      await gate.promise
      return fetchWorkItems(...args)
    }
  })
  const input = search('xyzzynavigation')
  await failSettings()
  await act(async () => gate.resolve())
  const task = document.querySelector('[cmdk-item][aria-selected="true"]')!
  expect(task.getAttribute('data-value')).toMatch(/^task:.*issues\/42$/)
  fireEvent.pointerMove(task)
  retrySettings()
  await resolveSettings()
  expect(selected()).toBe(task.getAttribute('data-value'))
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, metaKey: true })
  })
  expect(useAppStore.getState().modalData.linkedWorkItem).toMatchObject({ number: 42 })
})

it('preserves an explicitly selected task when Retry inserts Settings above it', async () => {
  seedTask()
  const input = search('terminal')
  await failSettings()
  await advance(600)
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  const task = selected()
  expect(task).toMatch(/^task:.*issues\/42$/)
  retrySettings()
  await resolveSettings()
  expect(screen.getAllByRole('option')[0]?.dataset.value).toBe(
    'settings:agents:agents-default-surface'
  )
  expect(selected()).toBe(task)
})

it('allows Tab and Shift+Tab to reach the Dialog focus scope from Retry', async () => {
  const input = search('terminal')
  await failSettings()
  const retry = screen.getByRole('button', { name: 'Retry settings' })
  retry.focus()
  fireEvent.keyDown(retry, { key: 'Tab' })
  expect(document.activeElement).toBe(input)
  fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(retry)
})

it.each(['reject', 'timeout'])(
  'drops pending and held Enter on %s until a fresh press',
  async (mode) => {
    const input = search('terminal')
    fireEvent.keyDown(input, { key: 'Enter' })
    if (mode === 'reject') {
      await failSettings()
    } else {
      await advance(100)
      expect(screen.queryByText('Loading settings…')).toBeNull()
      await advance(60)
      expect(screen.getByText('Loading settings…')).toBeTruthy()
      expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
        'Loading search results'
      )
      expect(screen.queryByRole('option')).toBeNull()
      await advance(1840)
    }
    expect(selected()).toBe('quick-action:new-terminal-tab')
    expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false)
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
    const previous = chunk
    retrySettings()
    await act(async () => {
      previous.resolve()
      await vi.dynamicImportSettled()
    })
    expect(selected()).toBe('quick-action:new-terminal-tab')
    await resolveSettings()
    expect(selected()).toBe('settings:agents:agents-default-surface')
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
    expect(screen.queryByRole('button', { name: 'Retry settings' })).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useAppStore.getState().settingsNavigationTarget?.sectionId).toBe(
      'agents-default-surface'
    )
  }
)

it.each(['ArrowDown', 'Home', 'End', 'PageDown', 'PageUp', 'j'])(
  'requires fresh Enter after a dropped %s during loading',
  async (key) => {
    const input = search('terminal')
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key, ctrlKey: ['j', 'Home', 'End'].includes(key) })
    fireEvent.keyDown(input, { key: 'Enter' })
    await resolveSettings()
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useAppStore.getState().settingsNavigationTarget?.sectionId).toBe('agents-installed')
  }
)

it.each(['blur', 'window blur', 'composition'])(
  'retains dropped navigation across %s',
  async (reason) => {
    const input = search('terminal')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    if (reason === 'blur') {
      fireEvent.blur(input)
      fireEvent.focus(input)
    } else if (reason === 'window blur') {
      window.dispatchEvent(new Event('blur'))
    } else {
      fireEvent.compositionStart(input)
      fireEvent.compositionEnd(input)
    }
    fireEvent.keyDown(input, { key: 'Enter' })
    await resolveSettings()
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useAppStore.getState().settingsNavigationTarget?.sectionId).toBe(
      'agents-default-surface'
    )
  }
)

it.each(['Linux', 'Windows'])(
  'keeps Enter after %s caret movement while loading',
  async (platform) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(platform)
    const input = search('terminal')
    fireEvent.keyDown(input, { key: 'Home' })
    fireEvent.keyDown(input, { key: 'End' })
    fireEvent.keyDown(input, { key: 'Enter' })
    await resolveSettings()
    expect(useAppStore.getState().settingsNavigationTarget?.sectionId).toBe(
      'agents-default-surface'
    )
  }
)

it.each(['resolve', 'fail'])('defers the implicit fallback on Retry until %s', async (outcome) => {
  const input = search('theme')
  await failSettings()
  retrySettings()
  fireEvent.change(input, { target: { value: 'terminal' } })
  expect(selected()).toBe('quick-action:new-terminal-tab')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  if (outcome === 'fail') {
    await failSettings()
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
    retrySettings()
  }
  await resolveSettings()
  expect(useAppStore.getState().settingsNavigationTarget?.sectionId).toBe(
    outcome === 'resolve' ? 'agents-default-surface' : undefined
  )
})

it('accepts explicit task selection during Retry and leaves IME confirmation alone', async () => {
  seedTask()
  const input = search('terminal')
  await failSettings()
  retrySettings()
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(selected()).toMatch(/^task:.*issues\/42$/)
  const shortcut = { key: 'Enter', ctrlKey: true, metaKey: true }
  fireEvent.keyDown(input, { ...shortcut, isComposing: true })
  fireEvent.keyDown(input, { ...shortcut, keyCode: 229 })
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  await act(async () => {
    fireEvent.keyDown(input, shortcut)
  })
  expect(useAppStore.getState().activeModal).toBe('new-workspace-composer')
  expect(useAppStore.getState().modalData.linkedWorkItem).toMatchObject({ number: 42 })
})

it.each(['Macintosh', 'Linux'])(
  'preserves the %s task composer shortcut through loading',
  async (platform) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(platform)
    seedTask()
    const input = search('xyzzynavigation')
    await advance(700)
    fireEvent.keyDown(input, {
      key: 'Enter',
      ctrlKey: platform === 'Linux',
      metaKey: platform === 'Macintosh'
    })
    await resolveSettings()
    expect(useAppStore.getState().activeModal).toBe('new-workspace-composer')
    expect(useAppStore.getState().modalData.linkedWorkItem).toMatchObject({ number: 42 })
  }
)

it('keeps Filter and chip activation out of the implicit Retry selection', async () => {
  useAppStore.setState({
    repos: [makeRepo(), { ...makeRepo(), id: 'repo-2', displayName: 'Other', path: '/tmp/other' }]
  })
  search('terminal')
  await failSettings()
  retrySettings()
  const trigger = screen.getByRole('button', { name: 'Filter results' })
  trigger.focus()
  expect(fireEvent.keyDown(trigger, { key: 'Enter' })).toBe(true)
  fireEvent.click(trigger)
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  fireEvent.click(trigger)
  const chips = document.querySelectorAll('[data-slot="palette-filter-chips"] button')
  expect(chips.length).toBe(2)
  for (const chip of chips) {
    expect(fireEvent.keyDown(chip, { key: 'Enter' })).toBe(true)
  }
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  expect(selected()).toBe('quick-action:new-terminal-tab')
  act(() => {
    useAppStore.getState().closeModal()
    useAppStore.getState().openModal('worktree-palette')
  })
  expect(document.querySelector('[data-slot="palette-filter-chips"]')).toBeNull()
})

it('keeps both retry shortcuts out of the selected terminal when both searches fail', async () => {
  useAppStore.setState({
    fetchWorkItems: async () => {
      throw new Error('offline')
    }
  })
  const input = search('terminal')
  await failSettings()
  for (const name of ['Retry tasks', 'Retry settings']) {
    const button = screen.getByRole('button', { name })
    button.focus()
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(button, { key: ' ' })).toBe(true)
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
    expect(selected()).toBe('quick-action:new-terminal-tab')
  }
  const retryTasks = screen.getByRole('button', { name: 'Retry tasks' })
  retryTasks.focus()
  fireEvent.click(retryTasks)
  expect(document.activeElement).toBe(input)
})

it('announces the committed Browser row after a controlled rerank', async () => {
  const input = search('terminal')
  await failSettings()
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(selected()).toBe('__create_worktree__')
  fireEvent.change(input, { target: { value: 'browser' } })
  retrySettings()
  await resolveSettings()
  const row = document.querySelector('[cmdk-item][aria-selected="true"]')!
  expect(row.getAttribute('data-value')).toBe('settings:browser')
  for (const element of [input, screen.getByRole('listbox')]) {
    expect(element.getAttribute('aria-activedescendant')).toBe(row.id)
  }
})

function seedRecents() {
  useAppStore.setState(
    makeRecentTabState({
      activeWorktreeId: null,
      refreshGitHubForWorktreeIfStale: () => {},
      unifiedTabsByWorktree: {
        'wt-alpha': [
          {
            ...makeUnifiedTab('tab-alpha', 'wt-alpha', 'term-alpha', 'Alpha chat'),
            lastFocusedAt: 2
          }
        ],
        'wt-beta': [
          { ...makeUnifiedTab('tab-beta', 'wt-beta', 'term-beta', 'Beta chat'), lastFocusedAt: 1 }
        ]
      }
    })
  )
}

function openRecents() {
  seedRecents()
  return search('')
}

it('moves to and opens the second recent before Settings loads', async () => {
  const input = openRecents()
  await advance(200)
  expect(screen.queryByText('Loading settings…')).toBeNull()
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(useAppStore.getState().activeTabId).toBe('term-beta')
})

it.each([0, 100])(
  'honors the second recent shortcut at %i ms once its snapshot commits',
  async (delay) => {
    openRecents()
    await advance(delay)
    act(() => emitCmdJRowIndexJump(1))
    expect(useAppStore.getState().activeTabId).toBe('term-beta')
  }
)

it.each([false, true])(
  'buffers a pre-mount digit only for its opening (reopen=%s)',
  async (reopen) => {
    seedRecents()
    const seed = {}
    const { openModal, closeModal } = useAppStore.getState()
    openModal('worktree-palette', seed)
    emitCmdJRowIndexJump(1)
    if (reopen) {
      closeModal()
      openModal('worktree-palette', seed)
    }
    render(<WorktreeJumpPalette />)
    await advance(100)
    expect(useAppStore.getState().activeTabId).toBe(reopen ? null : 'term-beta')
  }
)

it('discards a pre-mount digit when the opening is seeded with a search', async () => {
  seedRecents()
  useAppStore.getState().openModal('worktree-palette', { query: 'terminal' })
  emitCmdJRowIndexJump(1)
  render(<WorktreeJumpPalette />)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } })
  await advance(100)
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  expect(useAppStore.getState().activeTabId).toBeNull()
})

it('applies a digit to the committed cross-window order, even with local recents', async () => {
  const overview = Promise.withResolvers<OtherWindowTabOverview[]>()
  const selectedTabs: string[] = []
  vi.stubGlobal('api', {
    ...window.api,
    ownership: {
      listOtherWindowTabs: () => overview.promise,
      select: async (_ref: unknown, options: { tabId: string }) => selectedTabs.push(options.tabId)
    }
  })
  setWindowOwnershipSnapshot({
    claims: [],
    ownerByWorkspace: {},
    splitByWorkspace: {
      [workspaceIdentityOf('local', 'wt-alpha')]: [{ windowKey: 'popout', tabIds: ['remote-tab'] }]
    }
  })
  openRecents()
  await advance(100)
  act(() => emitCmdJRowIndexJump(1))
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  await act(async () => {
    overview.resolve([
      {
        windowKey: 'popout',
        hostId: 'local',
        workspaceKey: 'wt-alpha',
        tabId: 'remote-tab',
        entityId: 'remote-terminal',
        groupId: 'other-group',
        contentType: 'terminal',
        title: 'Other window',
        lastFocusedAt: 1.5,
        createdAt: 0
      }
    ])
  })
  expect(selectedTabs).toEqual(['remote-tab'])
  expect(useAppStore.getState().activeModal).toBe('none')
})

it('consumes an out-of-range digit when the final snapshot is empty', async () => {
  search('')
  act(() => emitCmdJRowIndexJump(1))
  act(() => seedRecents())
  await advance(100)
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  expect(useAppStore.getState().activeTabId).toBeNull()
})

it('allows bot-scope Enter despite an unresolved Settings import', async () => {
  useAppStore.setState({ settings: { ...getDefaultSettings('/tmp'), botsEnabled: true } })
  const input = search('')
  fireEvent(
    input,
    new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: '@',
      bubbles: true,
      cancelable: true
    })
  )
  fireEvent.change(input, { target: { value: 'terminal' } })
  await advance(200)
  expect(screen.queryByText('Loading settings…')).toBeNull()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(useAppStore.getState().activeModal).toBe('bot-templates')
})

it.each([200, 2000])('opens a task URL independently of Settings at %i ms', async (delay) => {
  const input = search('terminal')
  await advance(delay)
  const url = 'https://gitlab.com/demo/repo/-/issues/42'
  fireEvent.change(input, { target: { value: url } })
  expect(screen.queryByRole('button', { name: 'Retry settings' })).toBeNull()
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter' })
  })
  expect(useAppStore.getState().activeModal).toBe('new-workspace-composer')
  expect(useAppStore.getState().modalData.prefilledName).toBe(url)
})

it('retries the import while the timed-out factory is still pending', async () => {
  const input = search('theme')
  await advance(2000)
  const stalled = chunk
  retrySettings()
  fireEvent.keyDown(input, { key: 'Enter' })
  await resolveSettings()
  expect(useAppStore.getState().settingsNavigationTarget?.pane).toBe('appearance')
  await act(async () => {
    stalled.resolve()
    await vi.dynamicImportSettled()
  })
  expect(useAppStore.getState().settingsNavigationTarget?.pane).toBe('appearance')
})
