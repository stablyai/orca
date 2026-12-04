// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import { makeRepo, makeWorktree } from './worktree-jump-palette-test-fixtures'

const initialState = useAppStore.getState()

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
  expect(skeleton?.getAttribute('aria-busy')).toBe('true')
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

it('shows "No matches" only with no helper sentence in the empty state', async () => {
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
  expect(paragraphs).toHaveLength(1)
  expect(paragraphs[0]?.textContent).toBe('No matches')
})

it('configures CommandList for 150ms ease-out height glide without min-height reserve', () => {
  render(<WorktreeJumpPalette />)

  act(() => {
    useAppStore.setState({ activeModal: 'worktree-palette' })
  })

  const list = document.querySelector('[data-slot="command-list"]')
  expect(list).not.toBeNull()
  const className = list?.className ?? ''
  expect(className).toContain('transition-[height]')
  expect(className).toContain('duration-150')
  expect(className).toContain('ease-out')
  expect(className).toContain('motion-reduce:transition-none')
  expect(className).toContain('[scrollbar-gutter:stable]')
  expect(className).not.toMatch(/\bmin-h-/)
})
