// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import WorkspaceKanbanSettingsMenu from './WorkspaceKanbanSettingsMenu'

afterEach(() => {
  cleanup()
})

function MenuHarness({
  initialSync = false,
  onSyncChange
}: {
  initialSync?: boolean
  onSyncChange: (enabled: boolean) => void
}) {
  const [sync, setSync] = useState(initialSync)
  return (
    <TooltipProvider>
      <WorkspaceKanbanSettingsMenu
        workspaceStatuses={[{ id: 'in_progress', label: 'In Progress' }]}
        syncTaskStatusFromWorkspaceBoard={sync}
        onSyncTaskStatusFromWorkspaceBoardChange={(enabled) => {
          setSync(enabled)
          onSyncChange(enabled)
        }}
        onRenameStatus={vi.fn()}
        onChangeStatusColor={vi.fn()}
        onChangeStatusIcon={vi.fn()}
        onMoveStatus={vi.fn()}
        onRemoveStatus={vi.fn()}
        onAddStatus={vi.fn()}
      />
    </TooltipProvider>
  )
}

it('reaches Sync board and issue status with keyboard arrows and toggles it without closing the menu', async () => {
  const onSyncChange = vi.fn()
  render(<MenuHarness onSyncChange={onSyncChange} />)

  const trigger = screen.getByRole('button', { name: 'Workspace board settings' })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })

  const item = await screen.findByRole('menuitemcheckbox', {
    name: /Sync board and issue status/
  })
  expect(item.getAttribute('aria-checked')).toBe('false')
  expect(document.activeElement).toBe(item)

  fireEvent.keyDown(item, { key: ' ' })
  fireEvent.keyUp(item, { key: ' ' })
  expect(onSyncChange).toHaveBeenLastCalledWith(true)
  expect(item.getAttribute('aria-checked')).toBe('true')
  expect(screen.queryByRole('menu')).not.toBeNull()

  fireEvent.keyDown(item, { key: 'Enter' })
  expect(onSyncChange).toHaveBeenLastCalledWith(false)
  expect(item.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByRole('menu')).not.toBeNull()

  fireEvent.click(item)
  expect(onSyncChange).toHaveBeenLastCalledWith(true)
  expect(item.getAttribute('aria-checked')).toBe('true')
  expect(screen.queryByRole('menu')).not.toBeNull()
})
