import type { JSX } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { AutomationsStopLine } from '../../host-lifecycle/SshHostAutomationsNotice'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { useWorkspaceAutomationCount } from './use-workspace-automation-count'

/** What to know before deleting: the task's own warning, an Archive script that won't run, and automations that stop. */
export function DeleteWorktreeWarnings({
  task,
  localFiles,
  targets,
  repos,
  itemClassName
}: {
  task: string | null
  localFiles: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  targets: readonly Worktree[]
  repos: readonly Repo[]
  itemClassName?: string
}): JSX.Element {
  const t = useTranslate()
  const automationCount = useWorkspaceAutomationCount(targets, repos)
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
      <Collapse open={automationCount > 0}>
        <div className={itemClassName}>
          <AutomationsStopLine count={automationCount} />
        </div>
      </Collapse>
    </>
  )
}
