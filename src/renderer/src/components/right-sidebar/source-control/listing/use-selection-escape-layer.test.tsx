// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { useSourceControlSelection, type FlatEntry } from './use-selection'

const flatEntries: FlatEntry[] = ['a.ts', 'b.ts', 'c.ts'].map((path) => {
  const entry: GitStatusEntry = { path, status: 'modified', area: 'unstaged' }
  return { key: `unstaged::${path}`, entry, area: 'unstaged' }
})

function Harness({ layer }: { layer: 'none' | 'dialog' | 'context-menu' }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const { selectedKeys, handleSelect, handleContextMenu } = useSourceControlSelection({
    flatEntries,
    onOpenDiff: () => {},
    containerRef
  })
  return (
    <div ref={containerRef}>
      <output aria-label="selected">{selectedKeys.size}</output>
      {flatEntries.map(({ key, entry }) => (
        // Wired like uncommitted-entry-row.tsx: opening the menu reports the row.
        <ContextMenu key={key} onOpenChange={(open) => open && handleContextMenu(key)}>
          <ContextMenuTrigger asChild>
            <button type="button" onClick={(e) => handleSelect(e, key, entry)}>
              {entry.path}
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Stage</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ))}
      {layer === 'dialog' ? (
        <button type="button" onClick={() => setDialogOpen(true)}>
          Discard
        </button>
      ) : null}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogTitle>Discard changes</DialogTitle>
        </DialogContent>
      </Dialog>
    </div>
  )
}

const selectedCount = () => Number(screen.getByLabelText('selected').textContent)
// Cmd on macOS, Ctrl elsewhere; set both so the test holds on any platform.
const cmdClick = (path: string) =>
  fireEvent.click(screen.getByRole('button', { name: path }), { metaKey: true, ctrlKey: true })
const pressEscape = (target: Element) =>
  fireEvent.keyDown(target, { key: 'Escape', bubbles: true, cancelable: true })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('closes a dialog opened over a selection and keeps the selection', async () => {
  render(<Harness layer="dialog" />)
  cmdClick('a.ts')
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(selectedCount()).toBe(1)

  await act(async () => pressEscape(await screen.findByRole('dialog')))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(selectedCount()).toBe(1)
})

it('closes a row context menu and keeps the multi-selection', async () => {
  render(<Harness layer="context-menu" />)
  cmdClick('a.ts')
  cmdClick('b.ts')
  expect(selectedCount()).toBe(2)

  fireEvent.contextMenu(screen.getByRole('button', { name: 'b.ts' }))
  const item = await screen.findByRole('menuitem', { name: 'Stage' })
  expect(selectedCount()).toBe(2)

  await act(async () => pressEscape(item))
  expect(screen.queryByRole('menuitem', { name: 'Stage' })).toBeNull()
  expect(selectedCount()).toBe(2)
})

it('clears the selection on Escape when no layer is open', async () => {
  render(<Harness layer="none" />)
  cmdClick('a.ts')
  cmdClick('c.ts')
  expect(selectedCount()).toBe(2)

  await act(async () => pressEscape(document.body))
  expect(selectedCount()).toBe(0)
})
