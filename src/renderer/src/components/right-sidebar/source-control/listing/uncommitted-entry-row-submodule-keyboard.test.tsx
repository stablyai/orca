// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { UncommittedEntryRow } from './uncommitted-entry-row'

const onToggle = vi.fn()
const onStage = vi.fn(async () => {})

// A submodule whose checkout moved and has edits inside: one row the user expands to list them.
const submodule: GitStatusEntry = {
  path: 'vendor/lib',
  status: 'modified',
  area: 'unstaged',
  submodule: { commitChanged: true, trackedChanges: true, untrackedChanges: false }
}

beforeEach(() => {
  onToggle.mockReset()
  onStage.mockReset()
})
afterEach(cleanup)

function renderRow(entry: GitStatusEntry, isExpanded = false): void {
  render(
    <TooltipProvider>
      <UncommittedEntryRow
        entryKey={`${entry.area}::${entry.path}`}
        entry={entry}
        currentWorktreeId="wt-1"
        worktreePath="/repo"
        onRevealInExplorer={vi.fn()}
        onOpen={vi.fn()}
        onStage={onStage}
        onResolveConflict={vi.fn(async () => {})}
        onUnstage={vi.fn(async () => {})}
        onDiscard={vi.fn()}
        commentCount={0}
        submoduleExpansion={entry.submodule ? { isExpanded, onToggle } : undefined}
      />
    </TooltipProvider>
  )
}

const expander = (): HTMLElement => screen.getByRole('button', { name: 'lib' })

it("lists a submodule's changes from the keyboard and says whether it is expanded", () => {
  renderRow(submodule)
  const button = expander()
  expect(button.getAttribute('aria-expanded')).toBe('false')

  // A native button turns Enter and Space into a click with no click count.
  button.focus()
  expect(document.activeElement).toBe(button)
  fireEvent.click(button, { detail: 0 })
  expect(onToggle).toHaveBeenCalledTimes(1)

  cleanup()
  renderRow(submodule, true)
  expect(expander().getAttribute('aria-expanded')).toBe('true')
})

it('toggles once per click on the chevron or the row, and keeps Stage its own', () => {
  renderRow(submodule)
  fireEvent.click(expander(), { detail: 1 })
  fireEvent.click(screen.getByText('lib'), { detail: 1 })
  expect(onToggle).toHaveBeenCalledTimes(2)

  fireEvent.click(screen.getByRole('button', { name: 'Stage' }))
  expect(onStage).toHaveBeenCalledWith('vendor/lib')
  expect(onToggle).toHaveBeenCalledTimes(2)
})

it('gives an ordinary file row no expander', () => {
  renderRow({ path: 'src/app.ts', status: 'modified', area: 'unstaged' })
  expect(screen.queryByRole('button', { name: 'app.ts' })).toBeNull()
  expect(document.querySelector('[aria-expanded]')).toBeNull()
})
