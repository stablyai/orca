// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import ProjectCombobox from './ProjectCombobox'

afterEach(() => {
  cleanup()
})

function renderCombobox({
  onOpenFolderAsBlankWorkspace = vi.fn(),
  options = []
}: {
  onOpenFolderAsBlankWorkspace?: () => void
  options?: NewWorkspaceProjectOption[]
} = {}): { onOpenFolderAsBlankWorkspace: () => void; onValueChange: ReturnType<typeof vi.fn> } {
  const onValueChange = vi.fn()
  render(
    <TooltipProvider>
      <ProjectCombobox
        options={options}
        value={null}
        onValueChange={onValueChange}
        onManageProjects={vi.fn()}
        onOpenFolderAsBlankWorkspace={onOpenFolderAsBlankWorkspace}
      />
    </TooltipProvider>
  )
  fireEvent.focus(screen.getByRole('combobox', { name: 'Project' }))
  return { onOpenFolderAsBlankWorkspace, onValueChange }
}

describe('ProjectCombobox blank-workspace shortcut', () => {
  it('commits the blank-workspace row on click without changing the selected project', () => {
    const { onOpenFolderAsBlankWorkspace, onValueChange } = renderCombobox()

    fireEvent.click(screen.getByText('Open folder as blank workspace…'))

    expect(onOpenFolderAsBlankWorkspace).toHaveBeenCalledTimes(1)
    expect(onValueChange).not.toHaveBeenCalled()
  })

  it('arms the blank-workspace row with ArrowDown and commits it on Enter', () => {
    const { onOpenFolderAsBlankWorkspace } = renderCombobox()

    const input = screen.getByRole('combobox', { name: 'Project' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onOpenFolderAsBlankWorkspace).toHaveBeenCalledTimes(1)
  })

  it('keeps project rows as the default arm so Enter still selects a project', () => {
    const { onOpenFolderAsBlankWorkspace, onValueChange } = renderCombobox({
      options: [
        {
          kind: 'project',
          id: 'proj-1',
          projectId: 'proj-1',
          displayName: 'my-project',
          badgeColor: '#000000',
          detail: 'Project'
        }
      ]
    })

    const input = screen.getByRole('combobox', { name: 'Project' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onValueChange).toHaveBeenCalledWith('proj-1')
    expect(onOpenFolderAsBlankWorkspace).not.toHaveBeenCalled()
  })

  it('hides the blank-workspace row when the callback is not provided', () => {
    render(
      <TooltipProvider>
        <ProjectCombobox
          options={[]}
          value={null}
          onValueChange={vi.fn()}
          onManageProjects={vi.fn()}
        />
      </TooltipProvider>
    )
    fireEvent.focus(screen.getByRole('combobox', { name: 'Project' }))

    expect(screen.queryByText('Open folder as blank workspace…')).toBeNull()
    expect(screen.getByText('Manage projects')).toBeTruthy()
  })
})
