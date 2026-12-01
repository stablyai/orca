// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { BotSidebarRow } from './BotSidebarRow'

afterEach(cleanup)

function Row(): React.JSX.Element {
  return (
    <TooltipProvider>
      <BotSidebarRow
        avatar={null}
        name="Release crew"
        workspaceId="folder:release-crew"
        hostId={LOCAL_EXECUTION_HOST_ID}
        status={null}
        isUnread={false}
        isActive={false}
        onOpen={vi.fn()}
        onRename={vi.fn(async () => {})}
        age={null}
        line={null}
        hoverDetails={() => null}
        menuItems={null}
        menuFooter={null}
      />
    </TooltipProvider>
  )
}

const title = (): HTMLElement => screen.getByRole('button', { name: 'Release crew' })

it.each([
  ['Shift+F10', { key: 'F10', shiftKey: true }],
  ['the ContextMenu key', { key: 'ContextMenu' }]
])('opens the row menu with %s on the focused title', async (_name, key) => {
  render(<Row />)
  act(() => title().focus())
  fireEvent.keyDown(title(), key)
  expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeTruthy()
})

it('ignores F10 without Shift and repeated keydowns', () => {
  render(<Row />)
  act(() => title().focus())
  fireEvent.keyDown(title(), { key: 'F10' })
  fireEvent.keyDown(title(), { key: 'F10', shiftKey: true, repeat: true })
  expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull()
})

it('returns focus to the title when Escape closes the keyboard menu', async () => {
  render(<Row />)
  act(() => title().focus())
  fireEvent.keyDown(title(), { key: 'F10', shiftKey: true })
  const rename = await screen.findByRole('menuitem', { name: 'Rename' })
  fireEvent.keyDown(rename, { key: 'Escape' })
  // The menu's focus scope hands focus back on a timer after it unmounts.
  await waitFor(() => expect(document.activeElement).toBe(title()))
  expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull()
})
