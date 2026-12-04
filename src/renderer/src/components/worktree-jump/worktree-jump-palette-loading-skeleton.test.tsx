// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import {
  getWorktreeJumpPaletteEmptyState,
  type WorktreeJumpPaletteEmptyStateInput
} from './results/worktree-jump-palette-empty-state'
import { PaletteState } from './rows/worktree-jump-palette-row-content'
import { makeRepo, makeWorktree } from './worktree-jump-palette-test-fixtures'

const initialState = useAppStore.getState()

function makeEmptyStateInput(
  overrides: Partial<WorktreeJumpPaletteEmptyStateInput> = {}
): WorktreeJumpPaletteEmptyStateInput {
  return {
    filterActive: false,
    hasQuery: false,
    hasAnySearchableWorktrees: false,
    hasAnyProjectSearchCandidates: false,
    hasAnyMiddleResults: false,
    hasAnyOpenTabs: false,
    hasAnyWorktrees: false,
    ...overrides
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState({
    repos: [makeRepo()],
    worktreesByRepo: {
      'repo-1': [
        makeWorktree('repo-1::/tmp/ws-alpha', 'ws-alpha', {
          path: '/tmp/ws-alpha',
          branch: 'refs/heads/ws-alpha',
          lastActivityAt: 100
        })
      ]
    },
    activeModal: 'none'
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
  vi.useRealTimers()
})

it('renders the 8-row loading skeleton (not an empty list) before resultsReady', () => {
  render(<WorktreeJumpPalette />)

  act(() => {
    useAppStore.setState({ activeModal: 'worktree-palette' })
  })

  const list = document.querySelector('[data-slot="command-list"]')
  expect(list).not.toBeNull()
  const skeleton = list?.querySelector('[data-slot="palette-loading-skeleton"]')
  expect(skeleton).not.toBeNull()
  expect(skeleton?.getAttribute('role')).toBe('status')
  expect(list?.getAttribute('aria-busy')).toBe('true')
  expect(skeleton?.querySelectorAll('[data-slot="palette-skeleton-row"]').length).toBe(8)
  expect(
    skeleton?.querySelectorAll('[data-slot="palette-skeleton-section"]').length
  ).toBeGreaterThanOrEqual(1)
  // Skeleton rows must not register as cmdk selectable items.
  expect(document.querySelectorAll('[cmdk-item]').length).toBe(0)
})

it('uses "Jump to..." as the input placeholder', () => {
  render(<WorktreeJumpPalette />)

  act(() => {
    useAppStore.setState({ activeModal: 'worktree-palette' })
  })

  const input = document.querySelector<HTMLInputElement>('[cmdk-input]')
  expect(input).not.toBeNull()
  expect(input?.getAttribute('aria-label')).toBe('Jump to...')
  const wrapper = input?.closest('[data-cmdk-input-wrapper]')
  expect(wrapper?.textContent).toContain('Jump to...')
})

it('returns "No matches" only (no helper sentence) when a search query matches nothing', () => {
  const state = getWorktreeJumpPaletteEmptyState(
    makeEmptyStateInput({ hasQuery: true, hasAnySearchableWorktrees: true })
  )
  expect(state).toEqual({ title: 'No matches', subtitle: '' })

  const { container } = render(<PaletteState title={state.title} subtitle={state.subtitle} />)
  const paragraphs = Array.from(container.querySelectorAll('p'))
  expect(paragraphs).toHaveLength(1)
  expect(paragraphs[0]?.textContent).toBe('No matches')
})

it('preserves the active-filter empty state with title and helper sentence', () => {
  const state = getWorktreeJumpPaletteEmptyState(
    makeEmptyStateInput({ filterActive: true, hasQuery: true, hasAnySearchableWorktrees: true })
  )
  expect(state).toEqual({
    title: 'No results match the active filter',
    subtitle: 'Clear the filter above, or widen it to more hosts and projects.'
  })

  const { container } = render(<PaletteState title={state.title} subtitle={state.subtitle} />)
  const paragraphs = Array.from(container.querySelectorAll('p'))
  expect(paragraphs).toHaveLength(2)
  expect(paragraphs[0]?.textContent).toBe('No results match the active filter')
  expect(paragraphs[1]?.textContent).toBe(
    'Clear the filter above, or widen it to more hosts and projects.'
  )
})

it('preserves the no-query-with-worktrees empty state', () => {
  const state = getWorktreeJumpPaletteEmptyState(
    makeEmptyStateInput({ hasQuery: false, hasAnyWorktrees: true, hasAnyOpenTabs: false })
  )
  expect(state).toEqual({
    title: 'No other worktrees to switch to',
    subtitle: 'Type to search worktrees, settings, tabs, and actions.'
  })

  const { container } = render(<PaletteState title={state.title} subtitle={state.subtitle} />)
  const paragraphs = Array.from(container.querySelectorAll('p'))
  expect(paragraphs).toHaveLength(2)
  expect(paragraphs[0]?.textContent).toBe('No other worktrees to switch to')
  expect(paragraphs[1]?.textContent).toBe('Type to search worktrees, settings, tabs, and actions.')
})

it('preserves the nothing-at-all empty state when the palette has no worktrees or tabs', async () => {
  useAppStore.setState({
    repos: [],
    worktreesByRepo: {},
    openFiles: [],
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    activeModal: 'none'
  })

  render(<WorktreeJumpPalette />)

  act(() => {
    useAppStore.setState({ activeModal: 'worktree-palette' })
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })

  const empty = document.querySelector('[data-slot="command-empty"]')
  expect(empty).not.toBeNull()
  const paragraphs = Array.from(empty?.querySelectorAll('p') ?? [])
  expect(paragraphs).toHaveLength(2)
  expect(paragraphs[0]?.textContent).toBe('No active worktrees, settings, actions, or open tabs')
  expect(paragraphs[1]?.textContent).toBe('Create a worktree or open a tab in Orca to get started.')
})
