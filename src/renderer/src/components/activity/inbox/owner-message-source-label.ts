// Names the workspace an agent message came from, with what tells two of the same name apart.
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { basename } from '@/lib/path'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { MESSAGE_SOURCE_KEYS, selectMessageHostId } from './activity-inbox-message-source'

export type OwnerMessageSourceLabel = {
  name: string
  /** Project and folder; a removed workspace still has the folder its id names. */
  detail: string | null
  /** The folder in full, for a tooltip. */
  path: string | null
}

// Folders of one name differ by their parent, which a cut from the right would hide.
function shortFolder(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
}

export function useOwnerMessageSourceLabel(
  worktreeId: string | null,
  /** The computer that holds the message: another one's workspace may share the id. */
  messageHostId: ExecutionHostId
): OwnerMessageSourceLabel {
  const t = useTranslate()
  const hostId = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) =>
    worktreeId && messageHostId === LOCAL_EXECUTION_HOST_ID
      ? selectMessageHostId(s, worktreeId, null)
      : messageHostId
  )
  const owned = useWorktreeById(hostId ? worktreeId : null, hostId ?? undefined)
  // A paired web window lists its server's workspaces without that host.
  const unowned = useWorktreeById(!owned && isWebClientLocation() ? worktreeId : null)
  const workspace = owned ?? unowned
  const repoId = workspace?.repoId
  const project = useAppStoreFields(['repos'], ({ repos }) => {
    const rows = repos.filter((repo) => repo.id === repoId)
    return (rows.find((repo) => getRepoExecutionHostId(repo) === hostId) ?? rows[0])?.displayName
  })
  if (workspace) {
    const detail = [project, shortFolder(workspace.path)].filter(Boolean).join(' · ')
    return {
      name: workspace.displayName || basename(workspace.path),
      detail: detail || null,
      path: workspace.path
    }
  }
  const path = worktreeId === null ? null : splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  if (!path) {
    return { name: t('activityInbox.messageFromAgent', 'Agent'), detail: null, path: null }
  }
  return {
    name: basename(path) || path,
    detail: `${t('activityInbox.archiveRemovedWorkspace', 'Removed workspace')} · ${shortFolder(path)}`,
    path
  }
}
