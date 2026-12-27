import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import React from 'react'
import { CreateFromPicker } from '@/components/repo/CreateFromPicker'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useWorktreesForRepo } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type ComposerBaseRefPickerProps = {
  repoId: string
  baseBranch: string | undefined
  onBaseBranchChange: (value: string | undefined) => void
  resetHint: string | null | undefined
  readOnly?: boolean
  /** Drawn as one of the start page's chips, which show the reset hint under them. */
  chip?: boolean
}

/** Own store subscriptions only while the picker is shown, leaving the name section presentational. */
export function ComposerBaseRefPicker({
  repoId,
  baseBranch,
  onBaseBranchChange,
  resetHint,
  readOnly = false,
  chip = false
}: ComposerBaseRefPickerProps): React.JSX.Element {
  const t = useTranslate()
  const repoMap = useRepoMap()
  const repo = repoMap.get(repoId)
  const repoWorktrees = useWorktreesForRepo(repoId)
  const updateRepo = appStoreActions.updateRepo
  return (
    <div className="space-y-1">
      <CreateFromPicker
        // Why: branch search state is repo-scoped, so a project switch must drop it before the next paint.
        key={repoId}
        repoId={repoId}
        repoMap={repoMap}
        worktrees={repoWorktrees}
        value={baseBranch ?? ''}
        compact
        chip={chip}
        onCloseAutoFocus={
          chip
            ? (event) => {
                event.preventDefault()
                focusOpenStartPage()
              }
            : undefined
        }
        readOnly={readOnly}
        onValueChange={(nextBaseBranch) => onBaseBranchChange(nextBaseBranch || undefined)}
        onSetDefault={
          readOnly
            ? undefined
            : async (nextBaseBranch) => {
                const updated = await updateRepo(
                  repoId,
                  { worktreeBaseRef: nextBaseBranch },
                  repo ? { hostId: getRepoExecutionHostId(repo) } : undefined
                )
                if (!updated) {
                  toast.error(
                    t(
                      'auto.components.NewWorkspaceComposerCard.defaultBranchUpdateFailed',
                      'Could not update the project default branch. Try again.'
                    )
                  )
                }
              }
        }
      />
      {resetHint && !chip ? <p className="text-[11px] text-muted-foreground">{resetHint}</p> : null}
    </div>
  )
}

export default ComposerBaseRefPicker
