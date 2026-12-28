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
  selection: SmartSourceSelection | null
): Promise<PendingSmartGitHubSubmitResolution> {
  const linked =
    selection?.kind === 'gitlab-mr' && selection.item.number === linkedWorkItem.number
      ? selection
      : null
  const picked = linked?.repoId === repo.id ? linked : null
  let startPoint: GitLabMrStartPoint
  try {
    startPoint = await (picked?.pending ??
      resolveGitLabMrStartPointForRepo({
        repoId: repo.id,
        target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo)),
        mr: picked?.item ?? { number: linkedWorkItem.number }
      }))
  } catch (error) {
    if (linked?.mustResolve) {
      throw error
    }
    // An offline or deleted MR branch must not block Create; it keeps the composer's base.
    console.warn(`Failed to resolve start point for MR !${linkedWorkItem.number}:`, error)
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
