// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { NewWorkspaceComposerProjectSection } from './NewWorkspaceComposerProjectSection'

afterEach(() => {
  cleanup()
})

const PROJECT_OPTIONS: NewWorkspaceProjectOption[] = [
  {
    kind: 'project',
    id: 'proj-1',
    projectId: 'proj-1',
    displayName: 'my-project',
    badgeColor: '#000000',
    detail: 'Project'
  }
]

function renderSection({
  projectOptions = [],
  selectedProjectId = null,
  selectedRepoExecutionHostId = null,
  selectedEphemeralVmRecipeId = null,
  onOpenFolderAsBlankWorkspace = vi.fn()
}: {
  projectOptions?: NewWorkspaceProjectOption[]
  selectedProjectId?: string | null
  selectedRepoExecutionHostId?: ExecutionHostId | null
  selectedEphemeralVmRecipeId?: string | null
  onOpenFolderAsBlankWorkspace?: () => void
} = {}): void {
  render(
    <TooltipProvider>
      <NewWorkspaceComposerProjectSection
        projectOptions={projectOptions}
        selectedProjectId={selectedProjectId}
        selectedRepoExecutionHostId={selectedRepoExecutionHostId}
        selectedEphemeralVmRecipeId={selectedEphemeralVmRecipeId}
        onProjectChange={vi.fn()}
        projectError={null}
        projectDescriptionId="project-description"
        onAddProject={vi.fn()}
        focusNameInput={vi.fn()}
        shouldShowRunTargetPicker={false}
        projectHostSetupOptions={[]}
        ephemeralVmRecipes={[]}
        handleProjectHostSetupChange={vi.fn()}
        handleAddSshHost={vi.fn()}
        handleAddRemoteServer={vi.fn()}
        handleConnectRunTargetHost={async () => {}}
        handleSetLocation={vi.fn()}
        selectedRepoRequiresConnection={false}
        selectedRepoConnectionId={null}
        selectedRepoConnectInProgress={false}
        onConnectSelectedRepo={async () => {}}
        sshStatusLabel="Connected"
        connectButtonLabel="Connect"
        selectedProjectName=""
        onOpenFolderAsBlankWorkspace={onOpenFolderAsBlankWorkspace}
      />
    </TooltipProvider>
  )
  fireEvent.focus(screen.getByRole('combobox', { name: 'Project' }))
}

describe('NewWorkspaceComposerProjectSection blank-workspace shortcut', () => {
  it('offers the shortcut while no project is selected on the local host', () => {
    const onOpenFolderAsBlankWorkspace = vi.fn()
    renderSection({ onOpenFolderAsBlankWorkspace })

    fireEvent.click(screen.getByText('Open folder as blank workspace…'))

    expect(onOpenFolderAsBlankWorkspace).toHaveBeenCalledTimes(1)
  })

  it('offers the shortcut when the local host is selected explicitly', () => {
    renderSection({ selectedRepoExecutionHostId: 'local' })

    expect(screen.getByText('Open folder as blank workspace…')).toBeTruthy()
  })

  it('hides the shortcut once a project is selected', () => {
    renderSection({ projectOptions: PROJECT_OPTIONS, selectedProjectId: 'proj-1' })

    expect(screen.queryByText('Open folder as blank workspace…')).toBeNull()
  })

  it('hides the shortcut when the add-project target is a remote host', () => {
    renderSection({ selectedRepoExecutionHostId: 'ssh:devbox' })

    expect(screen.queryByText('Open folder as blank workspace…')).toBeNull()
  })

  it('hides the shortcut when an ephemeral VM recipe is selected', () => {
    renderSection({ selectedEphemeralVmRecipeId: 'recipe-1' })

    expect(screen.queryByText('Open folder as blank workspace…')).toBeNull()
  })
})
