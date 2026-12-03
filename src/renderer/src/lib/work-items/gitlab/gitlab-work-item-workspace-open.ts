import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  findGitLabWorkItemWorkspaceAttachment,
  type GitLabWorkItemAttachmentRef
} from '@/lib/work-items/gitlab/gitlab-work-item-workspace-attachment'

/** Re-read current workspace attachments at action time so existing GitLab workspaces open instead of duplicating. */
export function openGitLabWorkItemWorkspaceOrStart(
  item: GitLabWorkItemAttachmentRef,
  startWorkspace: () => void
): 'opened' | 'started' | 'failed' {
  const state = useAppStore.getState()
  const attached = findGitLabWorkItemWorkspaceAttachment(
    [...state.allWorktrees(), ...selectFolderWorkspaces(state).map(folderWorkspaceToWorktree)],
    item
  )
  if (!attached) {
    startWorkspace()
    return 'started'
  }

  const activation = activateAndRevealWorkspace(attached.id, {
    navigationIntent: 'user-open',
    ...(attached.hostId ? { executionHostId: attached.hostId } : {})
  })
  if (activation === false) {
    toast.error(
      item.type === 'mr'
        ? translate(
            'auto.components.TaskPage.unableToOpenAttachedMrWorkspace',
            'Unable to open the workspace attached to this merge request.'
          )
        : translate(
            'auto.components.TaskPage.585dba2989',
            'Unable to open the workspace attached to this issue.'
          )
    )
    return 'failed'
  }
  return 'opened'
}
