// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { useFileExplorerInlineInput } from '../mutations/useFileExplorerInlineInput'
import { useFileExplorerScopeTransition } from './use-file-explorer-scope-transition'

type Scope = { activeWorktreeId: string; displayRootPath: string }

const rowProjection = createFileExplorerRowProjection([])
const scrollRef = { current: null }
const rowScrolling = { cancelRevealTimers: vi.fn() }
const selection = { resetSelection: vi.fn() }

function renderExplorer(initial: Scope) {
  return renderHook(
    ({ activeWorktreeId, displayRootPath }: Scope) => {
      const inlineInputState = useFileExplorerInlineInput({
        activeWorktreeId,
        worktreePath: '/work/a',
        displayRootPath,
        expanded: new Set(),
        rowProjection,
        scrollRef,
        refreshDir: async () => {}
      })
      useFileExplorerScopeTransition({
        displayRootPath,
        activeWorktreeId,
        paneState: { inlineInputState, rowScrolling, scrollRef },
        selection,
        setBgMenuOpen: () => {}
      })
      return inlineInputState
    },
    { initialProps: initial }
  )
}

// Local workspaces share one mounted explorer; Cmd+<digit> switches without blurring the input.
it('closes an open inline input when the explorer switches workspaces', () => {
  const { result, rerender } = renderExplorer({ activeWorktreeId: 'A', displayRootPath: '/work/a' })
  act(() => result.current.startNew('file', '/work/a', 0))
  expect(result.current.inlineInput).not.toBeNull()

  rerender({ activeWorktreeId: 'B', displayRootPath: '/work/a' })

  expect(result.current.inlineInput).toBeNull()
})

it('still closes an open inline input on a root change within a workspace', () => {
  const { result, rerender } = renderExplorer({ activeWorktreeId: 'A', displayRootPath: '/work/a' })
  act(() => result.current.startNew('file', '/work/a', 0))

  rerender({ activeWorktreeId: 'A', displayRootPath: '/work/a/docs' })

  expect(result.current.inlineInput).toBeNull()
})
