import { toast } from 'sonner'
import { resolveMrBaseErrorMessage } from '@/lib/workspace/creation/work-item/launch-work-item-direct-messages'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { GitLabMrStartPoint } from '../../../../../shared/worktree/types'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { resolveGitLabMrStartPointForRepo } from '@/lib/source-control/review/gitlab-mr-start-point'
import type {
  PendingSmartGitHubSubmitResolution,
  SmartSourceSelection
} from './source-selection-decisions'

/** Openers such as Tasks link an MR without its start point, so Create resolves it. */
export async function resolveGitLabMrSubmit(
  linkedWorkItem: LinkedWorkItemSummary,
  repo: Repo,
  selection: SmartSourceSelection | null,
  baseBranch: string | undefined,
  isSubmissionCancelled: () => boolean
): Promise<PendingSmartGitHubSubmitResolution> {
  const picked =
    selection?.kind === 'gitlab-mr' &&
    selection.repoId === repo.id &&
    selection.item.number === linkedWorkItem.number
      ? selection
      : null
  const pending = picked?.pending
  let startPoint: GitLabMrStartPoint
  try {
    startPoint = await (pending ??
      resolveGitLabMrStartPointForRepo({
        repoId: repo.id,
        target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo)),
        mr: picked?.item ?? { number: linkedWorkItem.number }
      }))
  } catch (error) {
    // An offline or deleted MR branch must not block Create; it keeps the composer's base. Say so only
    // when that is the project default, which would pass for the MR's code. The picker reports its own lookup.
    if (!pending && !baseBranch && !isSubmissionCancelled()) {
      toast.error(resolveMrBaseErrorMessage(error))
    }
    return { kind: 'none' }
  }
  const { seedName, displayName } = getLinkedWorkItemWorkspaceName(linkedWorkItem)
  return {
    ...startPoint,
    kind: 'pr-start-point',
    workspaceName: seedName,
    displayName,
    linkedWorkItem,
    linkedIssueNumber: null,
    linkedPR: null
  }
}
