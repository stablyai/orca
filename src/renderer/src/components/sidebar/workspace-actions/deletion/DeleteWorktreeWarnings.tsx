import type { JSX } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { useRemovalLostTextLines } from './use-removal-lost-texts'

/** What to know before deleting: the task's own warning, unsent messages, and an Archive script that won't run. */
export function DeleteWorktreeWarnings({
  task,
  localFiles,
  targets,
  itemClassName
}: {
  task: string | null
  localFiles: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  /** Memoize targets, as the unsaved files notice asks. */
  targets: readonly WorktreePurgeTarget[]
  itemClassName?: string
}): JSX.Element {
  const t = useTranslate()
  // Closing a workspace's terminals goes without saying; losing words typed for an agent does not.
  const lostTextLines = useRemovalLostTextLines(targets, undefined, undefined, {
    includeSavedTerminals: false
  })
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
      <Collapse open={lostTextLines.length > 0}>
        {lostTextLines.map((line) => (
          <div key={line} className={itemClassName}>
            <DialogWarning>{line}</DialogWarning>
          </div>
        ))}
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
