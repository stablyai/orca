// @vitest-environment happy-dom
import type * as LazyModule from '@/app-shell/startup/lazy-with-retry'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as pluginCommands from '@/lib/plugins/commands/plugin-command-board-alias'
import { useAppStore } from '@/store'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { makeGroup, makeWorktree, makeRepo } from './worktree-jump-palette-test-fixtures'

let chunk: PromiseWithResolvers<void>

// Hold the import boundary, keeping the real metadata, ranking, cmdk, and selection actions.
vi.mock('@/app-shell/startup/lazy-with-retry', async (importOriginal) => {
  const api = await importOriginal<typeof LazyModule>()
  return {
    ...api,
    lazyWithPreload: (...args: Parameters<typeof api.lazyWithPreload>) => {
      const component = api.lazyWithPreload(...args)
      const load = component.load
      component.isLoaded = () => false
      component.load = () => chunk.promise.then(load)
      return component
    }
  }
})

const initialState = useAppStore.getState()

beforeEach(() => {
  chunk = Promise.withResolvers<void>()
  useAppStore.setState({
    activeModal: 'worktree-palette',
    activeWorktreeId: 'wt-alpha',
    settings: { ...getDefaultSettings('/tmp'), botsEnabled: false },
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
  useAppStore.setState(initialState, true)
  vi.restoreAllMocks()
})

async function search(query: string) {
  render(<WorktreeJumpPalette />)
  const input = screen.getByRole('combobox')
  await screen.findAllByRole('option')
  fireEvent.change(input, { target: { value: query } })
  return input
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
  const input = await search('terminal')
  expect(selected()).toBe('quick-action:new-terminal-tab')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  await resolveSettings()
  expect(useAppStore.getState().settingsNavigationTarget).toEqual({
    pane: 'agents',
    repoId: null,
    sectionId: 'agents-default-surface'
  })
})

it('applies navigation before Enter when only Create was available', async () => {
  const input = await search('project settings')
  expect(screen.getAllByRole('option')).toHaveLength(1)
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  fireEvent.keyDown(input, { key: 'Enter' })
  await resolveSettings()
  expect(useAppStore.getState().settingsNavigationTarget).toEqual({
    pane: 'repo',
    repoId: 'repo-1'
  })
})

it.each(['edit', 'reopen', 'blur', 'window blur', 'Escape'])(
  'discards pending input on %s',
  async (reason) => {
    const input = await search('theme')
    fireEvent.keyDown(input, { key: 'Enter' })
    if (reason === 'edit') {
      fireEvent.change(input, { target: { value: 'browser' } })
      fireEvent.change(input, { target: { value: 'theme' } })
    } else if (reason === 'reopen') {
      act(() => useAppStore.setState({ activeModal: 'none' }))
      act(() =>
        useAppStore.setState({ activeModal: 'worktree-palette', modalData: { query: 'theme' } })
      )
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

it('keeps the arrow-selected plugin in the capped section after 53 projects arrive', async () => {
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
  const input = await search('project settings')
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(selected()).toBe('quick-action:plugin:demo/two')
  await resolveSettings()
  expect(document.querySelectorAll('[data-value^="settings:"]')).toHaveLength(49)
  expect(selected()).toBe('quick-action:plugin:demo/two')
})

it('a pointer choice supersedes pending Enter and survives reranking', async () => {
  const input = await search('browser')
  fireEvent.keyDown(input, { key: 'Enter' })
  const split = document.querySelector('[data-value="quick-action:new-browser-tab-split-right"]')!
  fireEvent.pointerMove(split, { clientX: 42, clientY: 32 })
  await resolveSettings()
  expect(selected()).toBe('quick-action:new-browser-tab-split-right')
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
})

it('drops Enter on failure and retries the same query without activating a fallback', async () => {
  const input = await search('terminal')
  fireEvent.keyDown(input, { key: 'Enter' })
  await act(async () => chunk.reject(new Error('import failed')))
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  chunk = Promise.withResolvers<void>()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await resolveSettings()
  expect(selected()).toBe('settings:agents:agents-default-surface')
  expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})
