import { toast } from 'sonner'
import { pickCheckedSetupApproval } from '#shared/worktree/creation/approved-setup-hashes'
import { setupHooksCreateSource } from '#shared/worktree/setup-hooks-create-source'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import { confirmWorkspaceSetupDecision } from '@/lib/workspace/creation/setup/workspace-setup-trust'
import { getSuggestedCreatureName } from '@/lib/workspace/creation/worktree-name-suggestions'
import { formatWorkspaceCreateError } from '@/lib/workspace/creation/workspace-create-error-format'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import {
  dispatchCreatedWorkspaceAgentLaunch,
  resolveCreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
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
    tabMoveProject(from, tabId)?.id !== repoId
  if (creating.has(tabId) || cancelled()) {
    return
  }
  creating.add(tabId)
  let progress: string | number | undefined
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
    const created = await appStoreActions.createWorktree({
      repoId,
      name: getSuggestedCreatureName(selectWorktreesByRepo(useAppStore.getState())),
      setupDecision: setup.setupDecision,
      options: {
        executionHostId: from.hostId,
        nameWasGenerated: true,
        ...pickCheckedSetupApproval(setup)
      }
    })
    const owner = resolveCreatedWorkspaceOtherOwner(created, from.hostId, { repoId })
    let inOtherWindow = owner !== null
    const defaultTabs = created.defaultTabs?.tabs.length ? created.defaultTabs : undefined
    const hasLaunchWork = Boolean(created.setup || defaultTabs)
    if (hasLaunchWork && owner) {
      const creationId = createNonSecureContextUuid()
      const launch = await dispatchCreatedWorkspaceAgentLaunch({
        requestId: creationId,
        target: owner,
        payload: {
          kind: 'worktree-creation',
          creationId,
          repoId,
          agent: null,
          structuredLaunch: false,
          ...(created.setup ? { setup: created.setup } : {}),
          ...(defaultTabs ? { defaultTabs } : { setupOnly: true }),
          quickPrompt: ''
        }
      })
      if (launch.ok) {
        inOtherWindow = launch.windowKey !== currentWindowKey()
      }
    } else if (hasLaunchWork) {
      ensureWorktreeHasInitialTerminal(
        useAppStore.getState(),
        created.worktree.id,
        undefined,
        created.setup,
        undefined,
        defaultTabs,
        {
          executionHostId: from.hostId,
          callerProvidesSurface: true,
          activateCreatedTabs: false
        }
      )
    }
    if (!cancelled()) {
      await moveTabToWorkspace(
        worktreeId,
        tabId,
        { hostId: from.hostId, workspaceKey: created.worktree.id },
        inOtherWindow,
        true
      )
    }
  } catch (error) {
    const { title, message } = formatWorkspaceCreateError(error)
    toast.error(title, { description: message })
  } finally {
    creating.delete(tabId)
    if (progress !== undefined) {
      toast.dismiss(progress)
    }
  }
}
