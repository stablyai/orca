// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { UncommittedEntryRow } from './uncommitted-entry-row'

afterEach(cleanup)

const intentToAddRename: GitStatusEntry = {
  path: 'b.txt',
  oldPath: 'a.txt',
  status: 'renamed',
  area: 'unstaged'
}

it.each([
  ['Stage', 'onStage'],
  ['Discard changes', 'onDiscard']
] as const)('%s on an unstaged rename row hands over the whole row', (label, handler) => {
  const handlers = { onStage: vi.fn(), onDiscard: vi.fn() }
  render(
    <TooltipProvider>
      <UncommittedEntryRow
        entryKey="unstaged:b.txt"
        entry={intentToAddRename}
        currentWorktreeId="wt"
        worktreePath="/repo"
        onRevealInExplorer={vi.fn()}
        onOpen={vi.fn()}
        onStage={handlers.onStage}
        onResolveConflict={vi.fn()}
        onUnstage={vi.fn()}
        onDiscard={handlers.onDiscard}
        commentCount={0}
      />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: label }))
  expect(handlers[handler]).toHaveBeenCalledWith(intentToAddRename)
})
