import { toast } from 'sonner'
import { pickCheckedSetupApproval } from '#shared/worktree/creation/approved-setup-hashes'
import { setupHooksCreateSource } from '#shared/worktree/setup-hooks-create-source'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { refreshGitBashBeforeCreate } from '../creation/setup/refresh-git-bash-before-create'
import { confirmWorkspaceSetupDecision } from '../creation/setup/workspace-setup-trust'
import { getSuggestedCreatureName } from '../creation/worktree-name-suggestions'
import { formatWorkspaceCreateError } from '../creation/workspace-create-error-format'
import { resolveCreatedWorkspaceOtherOwner } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { workspaceTabCanLeave, moveTabToWorkspace } from './move-tab-to-workspace'
import { tabMoveProject } from './tab-move-targets'

const creating = new Set<string>()

export async function moveTabToNewWorkspace(
  worktreeId: string,
  tabId: string,
  from: WindowWorkspaceRef,
  repoId: string
): Promise<void> {
  const cancelled = (): boolean =>
    workspaceTabCanLeave(worktreeId, tabId)?.hostId !== from.hostId ||
    tabMoveProject(from)?.id !== repoId
  if (creating.has(tabId) || cancelled()) {
    return
  }
  creating.add(tabId)
  let progress: string | number | undefined
  let created
  try {
    refreshGitBashBeforeCreate()
    const setup = await confirmWorkspaceSetupDecision(
      useAppStore.getState,
      repoId,
      'inherit',
      from.hostId,
      cancelled,
      undefined,
      setupHooksCreateSource({})
    )
    if (setup === 'cancelled' || cancelled()) {
      return
    }
    progress = toast.loading(
      translate(
        'auto.components.sidebar.PendingWorktreeRow.creatingWorkspace',
        'Creating workspace…'
      )
    )
    created = await appStoreActions.createWorktree({
      repoId,
      name: getSuggestedCreatureName(selectWorktreesByRepo(useAppStore.getState())),
      setupDecision: setup.setupDecision,
      options: {
        executionHostId: from.hostId,
        nameWasGenerated: true,
        ...pickCheckedSetupApproval(setup)
      }
    })
  } catch (error) {
    const { title, message } = formatWorkspaceCreateError(error)
    toast.error(title, { description: message })
    return
  } finally {
    creating.delete(tabId)
    if (progress !== undefined) {
      toast.dismiss(progress)
    }
  }
  if (cancelled()) {
    return
  }
  const elsewhere = resolveCreatedWorkspaceOtherOwner(created, from.hostId, { repoId }) !== null
  await moveTabToWorkspace(
    worktreeId,
    tabId,
    { hostId: from.hostId, workspaceKey: created.worktree.id },
    elsewhere,
    true
  )
}
