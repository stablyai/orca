// @protected-copy
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'

/** The host deleted a detached checkout but could not park its commits on a branch: they are now
 *  held by no ref, so the recovery command stays on screen until the user closes it. */
export function warnIfDetachedCommitsNotSaved(
  removalResult: Pick<RemoveWorktreeResult, 'unsavedDetachedHead'> | undefined
): void {
  const head = removalResult?.unsavedDetachedHead
  if (!head) {
    return
  }
  toast.error(
    translate(
      'workspaceDeletion.detachedCommitsNotSavedTitle',
      "Workspace deleted, but its commits weren't saved"
    ),
    {
      id: `unsaved-detached-commits:${head}`,
      description: translate(
        'workspaceDeletion.detachedCommitsNotSavedDescription',
        "Quibo couldn't keep its unpushed commits on a branch. Recover them with: {{command}}",
        { command: `git branch <name> ${head}` }
      ),
      duration: Infinity,
      action: {
        label: translate('workspaceDeletion.copyCommitId', 'Copy commit ID'),
        onClick: () => void window.api.ui.writeClipboardText(head)
      }
    }
  )
}
