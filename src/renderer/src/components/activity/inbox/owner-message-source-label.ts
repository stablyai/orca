import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import {
  MESSAGE_SOURCE_KEYS,
  selectMessageHostId,
  selectMessageSourceLabel
} from './activity-inbox-message-source'

export type OwnerMessageSourceLabel = {
  name: string
  detail: string | null
  path: string | null
}

// Folders of one name differ by their parent, which a cut from the right would hide.
function shortFolder(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
}

export function useOwnerMessageSourceLabel(
  worktreeId: string | null,
  messageHostId: ExecutionHostId
): OwnerMessageSourceLabel {
  const t = useTranslate()
  const hostId = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) =>
    worktreeId && messageHostId === LOCAL_EXECUTION_HOST_ID
      ? selectMessageHostId(s, worktreeId, null)
      : messageHostId
  )
  const name = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) =>
    worktreeId && hostId ? selectMessageSourceLabel(s, worktreeId, hostId) : null
  )
  const path =
    worktreeId === null ? null : (splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? null)
  if (hostId !== null && name !== null) {
    return { name, detail: path ? shortFolder(path) : null, path }
  }
  if (!path) {
    return { name: name ?? t('activityInbox.messageFromAgent', 'Agent'), detail: null, path: null }
  }
  return {
    name: name ?? (basename(path) || path),
    detail: `${t('activityInbox.archiveRemovedWorkspace', 'Removed workspace')} · ${shortFolder(path)}`,
    path
  }
}
