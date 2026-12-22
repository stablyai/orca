import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { resolveFolderWorkspaceRowHost } from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  cloudSessionUrl,
  teleportCommand,
  type QuiboCloudSession
} from '../../../../shared/quibo/cloud-session'
import { createNewTerminalTab } from '../terminal/tab-lifecycle/terminal-tab-create'
import type { QuiboComputerOption } from './quibo-shell-types'

/** The project's checkout on the computer that recorded the session; the same path elsewhere is another folder. */
function findCheckoutId(
  state: Pick<AppState, 'repos' | 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups'>,
  computer: QuiboComputerOption,
  projectPath: string
): string | null {
  const hostId =
    computer.target.kind === 'environment'
      ? toRuntimeExecutionHostId(computer.target.environmentId)
      : LOCAL_EXECUTION_HOST_ID
  const worktreesByRepo = selectWorktreesByRepo(state)
  const path = normalizeRuntimePathForComparison(projectPath)
  for (const repo of state.repos.filter((entry) => getRepoExecutionHostId(entry) === hostId)) {
    const checkout = (worktreesByRepo[repo.id] ?? []).find(
      (worktree) =>
        !worktree.isArchived &&
        getWorktreeExecutionHostId(worktree, repo) === hostId &&
        normalizeRuntimePathForComparison(worktree.path) === path
    )
    if (checkout) {
      return checkout.id
    }
  }
  const folder = selectFolderWorkspaces(state).find((workspace) => {
    if (workspace.isArchived || normalizeRuntimePathForComparison(workspace.folderPath) !== path) {
      return false
    }
    const host = resolveFolderWorkspaceRowHost(state, workspace)
    return computer.target.kind === 'environment'
      ? host.kind === 'runtime' && host.environmentId === computer.target.environmentId
      : host.kind === 'local'
  })
  return folder ? folderWorkspaceKey(folder.id) : null
}

export function openCloudSession(session: QuiboCloudSession): void {
  const url = cloudSessionUrl(session.id)
  if (url) {
    openAppHttpLink(url, { destination: 'system' })
  }
}

export function teleportCloudSession(
  session: QuiboCloudSession,
  computer: QuiboComputerOption,
  selectSession: (worktreeId: string) => void,
  t: Translate
): void {
  const command = teleportCommand(session.id)
  if (!command) {
    return
  }
  const checkoutId = findCheckoutId(useAppStore.getState(), computer, session.projectPath)
  if (!checkoutId) {
    toast.error(
      t('quibo.shell.cloud.projectNotOpen', 'Add {{path}} on {{computer}} as a project first', {
        path: session.projectPath,
        computer: computer.label
      })
    )
    return
  }
  selectSession(checkoutId)
  createNewTerminalTab(checkoutId, undefined, {
    command,
    onSettled: (started) => {
      if (!started) {
        toast.error(t('quibo.shell.cloud.teleportFailed', 'Could not open a terminal to teleport'))
      }
    }
  })
}
