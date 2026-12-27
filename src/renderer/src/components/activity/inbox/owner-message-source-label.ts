// Names the workspace an agent message came from, with what tells two of the same name apart.
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { splitWorktreeId } from '#shared/worktree/id'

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

export function useOwnerMessageSourceLabel(worktreeId: string | null): OwnerMessageSourceLabel {
  const t = useTranslate()
  const workspace = useWorktreeById(worktreeId)
  const repo = useRepoById(workspace?.repoId ?? null)
  if (workspace) {
    const detail = [repo?.displayName, shortFolder(workspace.path)].filter(Boolean).join(' · ')
    return {
      name: workspace.displayName || basename(workspace.path),
      detail: detail || null,
      path: workspace.path
    }
  }
  const path = worktreeId === null ? null : splitWorktreeId(worktreeId)?.worktreePath
  if (!path) {
    return { name: t('activityInbox.messageFromAgent', 'Agent'), detail: null, path: null }
  }
  return {
    name: basename(path) || path,
    detail: `${t('activityInbox.archiveRemovedWorkspace', 'Removed workspace')} · ${shortFolder(path)}`,
    path
  }
}
