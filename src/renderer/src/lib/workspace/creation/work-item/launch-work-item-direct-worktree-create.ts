import { pickApprovedSetupHashes } from '../../../../../../shared/worktree/creation/approved-setup-hashes'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  GitHubPrStartPoint,
  GitLabMrStartPoint
} from '../../../../../../shared/worktree/types'
import type { WorkspaceSource } from '../../../../../../shared/workspace/creation/workspace-source'
import type { SetupDecision } from '../../../../../../shared/worktree/create-types'
import type { AppState } from '@/store/types'
import { gitLabIssueNumber } from '@/lib/workspace/creation/work-item/launch-work-item-direct-messages'
import type { LaunchableWorkItem } from '@/lib/workspace/creation/work-item/launch-work-item-direct-types'

export function createDirectWorkItemWorktree(args: {
  readonly store: AppState
  readonly repoId: string
  readonly workspaceName: string
  readonly displayName: string
  readonly resolvedBaseBranch?: string
  readonly setupDecision: SetupDecision
  readonly confirmedSetup: Parameters<typeof pickApprovedSetupHashes>[0]
  readonly telemetrySource?: WorkspaceSource
  readonly item: LaunchableWorkItem
  readonly itemType: LaunchableWorkItem['type']
  readonly itemNumber: number | null
  readonly reviewStart?: GitHubPrStartPoint | GitLabMrStartPoint
  readonly executionHostId?: ExecutionHostId
}) {
  const { store, item, itemType, itemNumber, reviewStart } = args
  return store.createWorktree(
    args.repoId,
    args.workspaceName,
    args.resolvedBaseBranch,
    args.setupDecision,
    undefined,
    args.telemetrySource,
    args.displayName,
    itemType === 'issue' && itemNumber ? itemNumber : undefined,
    itemType === 'pr' && itemNumber ? itemNumber : undefined,
    reviewStart?.pushTarget,
    undefined,
    item.linearIdentifier,
    reviewStart?.branchNameOverride,
    undefined,
    itemType === 'mr' && itemNumber ? itemNumber : undefined,
    gitLabIssueNumber({ ...item, type: itemType, number: itemNumber }),
    undefined,
    undefined,
    undefined,
    item.linearWorkspaceId,
    item.linearOrganizationUrlKey,
    undefined,
    undefined,
    undefined,
    reviewStart?.compareBaseRef,
    {
      executionHostId: args.executionHostId,
      ...pickApprovedSetupHashes(args.confirmedSetup)
    }
  )
}
