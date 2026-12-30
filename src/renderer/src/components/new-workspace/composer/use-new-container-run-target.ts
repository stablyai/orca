import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getProjectHostSetupSelectionKey } from '@/lib/workspace/creation/project-host-setup-options'
import { useContainerHostSupport } from '@/runtime/hosts/container/use-container-host-support'
import { useConfirmContainer } from '@/runtime/hosts/container/use-confirm-container'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { NewContainerRow } from '../run-target/WorkspaceRunTargetCombobox'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

const INSTALLER_URL = 'https://github.com/apple/container/releases/latest'

/** shortcut: only the icon marks Home, add a saved mark when another folder needs the House icon. */
function isHomeProject(repo: Pick<Repo, 'kind' | 'repoIcon'>): boolean {
  return isFolderRepo(repo) && repo.repoIcon?.type === 'lucide' && repo.repoIcon.name === 'House'
}

/** The "Container" row of Run on. The container starts when the user creates the workspace. */
export function useNewContainerRunTarget({
  noProjectRunOn,
  selectedRepo,
  selectedRepoProjectId,
  selectedRepoExecutionHostId,
  projectHostSetupOptions,
  newContainerSelected,
  onNewContainerSelect,
  onEphemeralVmRecipeChange,
  onProjectHostSetupChange,
  onNestedDialogOpenChange
}: NewWorkspaceComposerCardProps): NewContainerRow | undefined {
  const t = useTranslate()
  const support = useContainerHostSupport()
  const projects = useAppStoreKey('projects')
  const confirmContainer = useConfirmContainer()
  const project = projects.find((entry) => entry.id === selectedRepoProjectId)
  const local = projectHostSetupOptions?.find(
    (option) => option.kind === 'ready' && option.hostId === LOCAL_EXECUTION_HOST_ID
  )
  if (support === 'unsupported' || !(noProjectRunOn || local)) {
    return undefined
  }
  if (noProjectRunOn || !local || !project || !selectedRepo) {
    return { unavailable: t('startPage.hostNeedsProject', 'Needs a project') }
  }
  if (isHomeProject(selectedRepo)) {
    return { unavailable: t('containerHost.homeUnavailable', 'Unavailable for Home') }
  }
  if (support === 'needs-tool') {
    return {
      needsInstall: true,
      onSelect: () => void openAppHttpLink(INSTALLER_URL, { destination: 'system' })
    }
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
    const confirmed = await confirmContainer(project.displayName)
    onNestedDialogOpenChange?.(false)
    if (!confirmed) {
      return
    }
    // The container gets the files of this Mac, so the branches must come from here too.
    if (selectedRepoExecutionHostId !== LOCAL_EXECUTION_HOST_ID) {
      onProjectHostSetupChange?.(getProjectHostSetupSelectionKey(local))
    }
    onEphemeralVmRecipeChange?.(null)
    onNewContainerSelect?.(project.id)
  }
  return { selected: newContainerSelected, onSelect: () => void onSelect() }
}
