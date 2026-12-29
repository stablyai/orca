import { useTranslate } from '@/i18n/use-translate'
import { getProjectHostSetupSelectionKey } from '@/lib/workspace/creation/project-host-setup-options'
import { isHomeProject } from '@/runtime/hosts/container/move-project-to-container'
import { useContainerHostsAvailable } from '@/runtime/hosts/container/use-container-hosts-available'
import { useConfirmContainer } from '@/runtime/hosts/container/use-move-project-to-container'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { NewContainerRow } from '../run-target/WorkspaceRunTargetCombobox'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

/** The "Container" row of Run on. The container starts when the user creates the workspace. */
export function useNewContainerRunTarget({
  noProjectRunOn,
  selectedRepo,
  selectedRepoProjectId,
  selectedRepoExecutionHostId,
  projectHostSetupOptions,
  newContainerSelected,
  onNewContainerSelect,
  onProjectHostSetupChange,
  onNestedDialogOpenChange
}: NewWorkspaceComposerCardProps): NewContainerRow | undefined {
  const t = useTranslate()
  const available = useContainerHostsAvailable()
  const projects = useAppStoreKey('projects')
  const confirmContainer = useConfirmContainer()
  const project = projects.find((entry) => entry.id === selectedRepoProjectId)
  const local = projectHostSetupOptions?.find(
    (option) => option.kind === 'ready' && option.hostId === LOCAL_EXECUTION_HOST_ID
  )
  if (!available || !(noProjectRunOn || local)) {
    return undefined
  }
  if (noProjectRunOn || !local || !project || !selectedRepo) {
    return { unavailable: t('startPage.hostNeedsProject', 'Needs a project') }
  }
  if (isHomeProject(selectedRepo)) {
    return { unavailable: t('containerHost.homeUnavailable', 'Unavailable for Home') }
  }
  const onSelect = async (): Promise<void> => {
    if (newContainerSelected) {
      return
    }
    // The dialog gives the focus back, and the Run on field opens its menu on focus.
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    // Also blocks the keyboard shortcut that creates the workspace.
    onNestedDialogOpenChange?.(true)
    const confirmed = await confirmContainer(project)
    onNestedDialogOpenChange?.(false)
    if (!confirmed) {
      return
    }
    // The container gets the files of this Mac, so the branches must come from here too.
    if (selectedRepoExecutionHostId !== LOCAL_EXECUTION_HOST_ID) {
      onProjectHostSetupChange?.(getProjectHostSetupSelectionKey(local))
    }
    onNewContainerSelect?.(project.id)
  }
  return { selected: newContainerSelected, onSelect: () => void onSelect() }
}
