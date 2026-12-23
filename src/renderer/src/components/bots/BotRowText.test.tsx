// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { BotFolderRow } from './BotFolderRow'
import { BotRow } from './BotRow'
import { BotRowText } from './BotRowText'

afterEach(cleanup)

it('folds from the chevron alone, by click or key, and keeps the time and state readable', () => {
  const onOpen = vi.fn()
  const onToggle = vi.fn()
  render(
    <div onClick={onOpen} onKeyDown={onOpen}>
      <BotRowText value="6m" fold={{ open: false, name: 'Ada', onToggle }}>
        Ada
      </BotRowText>
      <BotRowText value="7m" mark="working" fold={{ open: true, name: 'Bo', onToggle }}>
        Bo
      </BotRowText>
    </div>
  )
  const chevron = screen.getByRole('button', { name: 'Unfold Ada', expanded: false })
  chevron.focus()
  expect(document.activeElement).toBe(chevron)
  fireEvent.keyDown(chevron, { key: 'Enter' })
  fireEvent.click(chevron)
  expect(onToggle).toHaveBeenCalledTimes(1)
  expect(onOpen).not.toHaveBeenCalled()
  expect(screen.getByText('6m')).toBeTruthy()
  // The working mark takes the time's place.
  expect(screen.queryByText('7m')).toBeNull()
  const working = screen.getByRole('button', { name: 'Fold Bo', expanded: true })
  const description = document.getElementById(working.getAttribute('aria-describedby') ?? '')
  expect(description?.getAttribute('aria-label')).toBe('Working')
})

it('ends bot and folder rows on one shared edge', () => {
  const { container } = render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <BotRow
          bot={makeTestBot({ id: 'ada', name: 'Ada', folderWorkspaceId: 'fw-ada' })}
          home={makeFolderWorkspace({ id: 'fw-ada', folderPath: '/bots/ada' })}
          isActive={false}
          onOpen={() => {}}
        />
        <BotFolderRow
          row={{
            kind: 'folder',
            id: 'folder:trips',
            folder: { id: 'trips', name: 'Trips', icon: 'Layers', folded: true, keys: [] },
            members: [],
            depth: 0,
            siblings: ['folder:trips'],
            hasChildren: false
          }}
          permissions={new Set()}
          onReview={() => {}}
          dragging={false}
          filtered={false}
        />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  const insets = [...container.querySelectorAll('[class~="group/row-end"]')].map((row) =>
    [...row.classList].filter((name) => name.startsWith('pr-'))
  )
  expect(insets).toEqual([['pr-2.5'], ['pr-2.5']])
})
