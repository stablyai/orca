// @protected-copy
import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type {
  PreservedWorktreeBranch,
  RemoveWorktreeResult
} from '../../../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { WorktreeForceDeleteButton } from './WorktreeForceDeleteButton'

type PreservedBranchWorktree = Pick<Worktree, 'displayName' | 'isMainWorktree'>

type PreservedBranchToastBodyProps = {
  branch: string
  description: string
  forceDeleteLabel: string | undefined
  onForceDelete: (() => Promise<void>) | undefined
  onAlwaysForceDelete: (() => Promise<void>) | undefined
}

function preservedBranchToastId(branchName: string, expectedHead: string | undefined): string {
  return `preserved-branch:${branchName}:${expectedHead ?? 'unknown'}`
}

type PreservedBranchReason = PreservedWorktreeBranch['reason']

function getPreservedBranchTitle(isWorkspace: boolean, reason: PreservedBranchReason): string {
  if (reason === 'detached-commits') {
    return isWorkspace
      ? translate(
          'workspaceDeletion.detachedCommitsWorkspaceTitle',
          'Workspace deleted, commits saved'
        )
      : translate(
          'workspaceDeletion.detachedCommitsWorktreeTitle',
          'Worktree deleted, commits saved'
        )
  }
  return isWorkspace
    ? translate('auto.store.slices.worktrees.5366d13eec', 'Workspace deleted, branch kept')
    : translate('auto.store.slices.worktrees.2e17f825d4', 'Worktree deleted, branch kept')
}

// Orca created a detached checkout's branch itself, so "Git couldn't delete it" would hide that
// Force Delete discards the only ref holding the user's commits.
function getPreservedBranchDescription(reason: PreservedBranchReason): string {
  if (reason === 'protected') {
    return translate('workspaceDeletion.protectedBranchDescription', 'This branch is protected.')
  }
  if (reason === 'unverified') {
    return translate(
      'workspaceDeletion.unverifiedBranchDescription',
      'Orca couldn’t verify the default branch.'
    )
  }
  return reason === 'detached-commits'
    ? translate(
        'workspaceDeletion.detachedCommitsDescription',
        'Its unpushed commits are on this new branch.'
      )
    : translate('workspaceDeletion.preservedBranchDescription', "Git couldn't safely delete it.")
}

// Use a custom footer so long branch names do not squeeze Sonner’s native action row.
function PreservedBranchToastBody({
  branch,
  description,
  forceDeleteLabel,
  onForceDelete,
  onAlwaysForceDelete
}: PreservedBranchToastBodyProps): React.JSX.Element {
  const t = useTranslate()
  const [deleting, setDeleting] = useState(false)
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-2.5">
      <div className="flex w-full min-w-0 flex-col items-start gap-1.5">
        <p className="min-w-0 max-w-full break-words text-sm leading-5 text-popover-foreground/80">
          {description}
        </p>
        <Tooltip>
          <TooltipTrigger asChild>
            <code
              tabIndex={0}
              className="inline-block max-w-full cursor-default truncate rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs leading-5 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {branch}
            </code>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            sideOffset={6}
            wrap="normal"
            className="max-w-[min(24rem,calc(100vw-2rem))]"
          >
            <code className="break-all font-mono">{branch}</code>
          </TooltipContent>
        </Tooltip>
      </div>
      {forceDeleteLabel && onForceDelete ? (
        <div className="min-w-0 max-w-full">
          <WorktreeForceDeleteButton
            menuSide="top"
            menuAlign="start"
            disabled={deleting}
            onForceDelete={() => {
              setDeleting(true)
              void onForceDelete().finally(() => setDeleting(false))
            }}
            onAlwaysForceDelete={onAlwaysForceDelete}
            moreActionsLabel={t(
              'workspaceDeletion.moreBranchActions',
              'More branch delete options'
            )}
            alwaysForceDeleteLabel={t(
              'workspaceDeletion.alwaysForceDeleteBranches',
              'Always delete preserved branches'
            )}
            alwaysForceDeleteDescription={t(
              'workspaceDeletion.alwaysForceDeleteBranchesDescription',
              'Applies to branches kept after future workspace deletions.'
            )}
          >
            <Trash2 className="size-3.5" />
            <span className="truncate">{forceDeleteLabel}</span>
          </WorktreeForceDeleteButton>
        </div>
      ) : null}
    </div>
  )
}

export function showPreservedBranchToast(
  result: RemoveWorktreeResult | undefined,
  worktree: PreservedBranchWorktree | undefined,
  onForceDelete: (branchName: string, expectedHead: string) => void | Promise<'keep' | 'dismiss'>,
  onAlwaysForceDelete?: () => Promise<void>
): void {
  const preservedBranch = result?.preservedBranch
  const branch = preservedBranch?.branchName
  if (!branch) {
    return
  }

  const isWorkspace = worktree?.isMainWorktree === true
  const expectedHead = preservedBranch.head
  const toastId = preservedBranchToastId(branch, expectedHead)
  const forceDeleteLabel = expectedHead
    ? translate('auto.store.slices.worktrees.e50495aae6', 'Force Delete Branch')
    : undefined
  const description = getPreservedBranchDescription(preservedBranch.reason)
  const forceDelete = expectedHead
    ? async (): Promise<void> => {
        // A later removal can reuse this branch and tip while the host checks the first one.
        const current = toast.getToasts().find((entry) => entry.id === toastId)
        if (
          (await onForceDelete(branch, expectedHead)) !== 'keep' &&
          current &&
          toast.getToasts().includes(current)
        ) {
          toast.dismiss(toastId)
        }
      }
    : undefined

  toast.warning(getPreservedBranchTitle(isWorkspace, preservedBranch.reason), {
    id: toastId,
    description: (
      <PreservedBranchToastBody
        branch={branch}
        description={description}
        forceDeleteLabel={forceDeleteLabel}
        onForceDelete={forceDelete}
        onAlwaysForceDelete={onAlwaysForceDelete}
      />
    ),
    dismissible: true,
    ...(expectedHead ? { duration: Infinity } : {})
  })
}
