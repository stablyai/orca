import type { JSX } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'

/** What to know before deleting: the task's own warning, and an Archive script that won't run. */
export function DeleteWorktreeWarnings({
  task,
  localFiles,
  itemClassName
}: {
  task: string | null
  localFiles: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  itemClassName?: string
}): JSX.Element {
  const t = useTranslate()
  const archiveHookOnlyInCheckout = [...localFiles.values()].some(
    (state) => state.status === 'complete' && state.files.archiveHookOnlyInCheckout
  )
  return (
    <>
      <Collapse open={Boolean(task)}>
        {task ? (
          <div className={itemClassName}>
            <DialogWarning>{task}</DialogWarning>
          </div>
        ) : null}
      </Collapse>
      <Collapse open={archiveHookOnlyInCheckout}>
        <div className={itemClassName}>
          <DialogWarning>
            {t(
              'components.workspace.delete.archiveHookOnlyInCheckout',
              "The archive script won't run: it's in the checkout's orca.yaml, but the project root has no orca.yaml. To run it, save the same command in Project Settings › Hooks first."
            )}
          </DialogWarning>
        </div>
      </Collapse>
    </>
  )
}
