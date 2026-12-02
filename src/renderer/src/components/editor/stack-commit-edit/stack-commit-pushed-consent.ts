import { translate } from '@/i18n/i18n'
import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isCommitDiffTab } from './stack-commit-edit-context'
import { readStackCommitEditability } from './use-stack-commit-editability'

/** Tabs whose user already agreed to rewrite pushed history; asked once per tab. */
const pushedRewriteConsent = new Set<string>()

export function hasPushedRewriteConsent(fileId: string): boolean {
  return pushedRewriteConsent.has(fileId)
}

/** True unless this save would rewrite a pushed commit and the user declines (or can't be asked). */
export async function confirmPushedStackCommitRewrite(
  file: OpenFile,
  filePath: string,
  confirm: ConfirmationDialogContextValue | null
): Promise<boolean> {
  if (!isCommitDiffTab(file) || pushedRewriteConsent.has(file.id)) {
    return true
  }
  const editability = await readStackCommitEditability(file, filePath)
  if (editability?.editable !== true || !editability.pushed) {
    return true
  }
  const confirmed =
    confirm !== null &&
    (await confirm({
      title: translate('editor.stackCommitEdit.pushedTitle', 'Rewrite a pushed commit?'),
      description: translate(
        'editor.stackCommitEdit.pushedDescription',
        'This commit is already on the remote branch. Saving rewrites it and every commit after it, so the branch will need a force push.'
      ),
      confirmLabel: translate('editor.stackCommitEdit.pushedConfirm', 'Rewrite'),
      confirmVariant: 'destructive'
    }))
  if (confirmed) {
    pushedRewriteConsent.add(file.id)
  }
  return confirmed
}
