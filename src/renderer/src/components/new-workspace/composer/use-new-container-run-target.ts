import { useLatestHandler } from '@/lib/use-latest-handler'
import { useContainerHostsAvailable } from '@/runtime/hosts/container/use-container-hosts-available'
import { isHomeProject } from '@/runtime/hosts/container/move-project-to-container'
import { useMoveProjectToContainer } from '@/runtime/hosts/container/use-move-project-to-container'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { NewContainerRow } from '../run-target/WorkspaceRunTargetCombobox'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

/** The "New container" row of Run on: it runs the selected project in a container, then selects it there. */
export function useNewContainerRunTarget({
  noProjectRunOn,
  selectedRepo,
  selectedRepoProjectId,
  projectHostSetupOptions,
  onRepoChange,
  onNestedDialogOpenChange
}: NewWorkspaceComposerCardProps): { moving: boolean; newContainer?: NewContainerRow } {
  const available = useContainerHostsAvailable()
  const projects = useAppStoreKey('projects')
  const { moving, move } = useMoveProjectToContainer()
  // The list of repos changes during the move, so an older handler does not know the new repo.
  const selectRepo = useLatestHandler((repoId: string) =>
    onRepoChange(repoId, { preserveStartFrom: true, resetHost: true })
  )
  const project = projects.find((entry) => entry.id === selectedRepoProjectId)
  const isLocal = projectHostSetupOptions?.some(
    (option) => option.kind === 'ready' && option.hostId === LOCAL_EXECUTION_HOST_ID
  )
  if (!available || !(noProjectRunOn || isLocal)) {
    return { moving }
  }
  if (noProjectRunOn || !project || !selectedRepo || isHomeProject(selectedRepo)) {
    return { moving, newContainer: {} }
  }
  const onNewContainer = async (): Promise<void> => {
    // Also blocks the keyboard shortcut that creates the workspace.
    onNestedDialogOpenChange?.(true)
    const repoId = await move(project)
    onNestedDialogOpenChange?.(false)
    if (repoId) {
      selectRepo(repoId)
    }
  }
  return { moving, newContainer: { onSelect: () => void onNewContainer() } }
}
