import { pickCheckedSetupApproval } from '#shared/worktree/creation/approved-setup-hashes'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitHubPrStartPoint, GitLabMrStartPoint } from '#shared/worktree/types'
import type { WorkspaceSource } from '#shared/workspace/creation/workspace-source'
import type { SetupDecision } from '#shared/worktree/create-types'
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
  readonly confirmedSetup: Parameters<typeof pickCheckedSetupApproval>[0]
  readonly telemetrySource?: WorkspaceSource
  readonly item: LaunchableWorkItem
  readonly itemType: LaunchableWorkItem['type']
  readonly itemNumber: number | null
  readonly reviewStart?: GitHubPrStartPoint | GitLabMrStartPoint
  readonly executionHostId?: ExecutionHostId
  readonly agent: TuiAgent | null
}) {
  const { store, item, itemType, itemNumber, reviewStart } = args
  // Preserve canonical cross-repo GitHub issue identity when direct launch targets a default project.
  const linkedWorkItem =
    itemType === 'issue' &&
    itemNumber !== null &&
    item.url &&
    (!item.provider || item.provider === 'github')
      ? {
          provider: 'github' as const,
          type: 'issue' as const,
          number: itemNumber,
          title: item.title,
          url: item.url,
          ...(item.repoId ? { repoId: item.repoId } : {})
        }
      : undefined
  return store.createWorktree({
    repoId: args.repoId,
    name: args.workspaceName,
    baseBranch: args.resolvedBaseBranch,
    setupDecision: args.setupDecision,
    telemetrySource: args.telemetrySource,
    displayName: args.displayName,
    linkedIssue: itemType === 'issue' && itemNumber ? itemNumber : undefined,
    linkedPR: itemType === 'pr' && itemNumber ? itemNumber : undefined,
    pushTarget: reviewStart?.pushTarget,
    linkedLinearIssue: item.linearIdentifier,
    branchNameOverride: reviewStart?.branchNameOverride,
    linkedGitLabMR: itemType === 'mr' && itemNumber ? itemNumber : undefined,
    linkedGitLabIssue: gitLabIssueNumber({ ...item, type: itemType, number: itemNumber }),
    linkedLinearIssueWorkspaceId: item.linearWorkspaceId,
    linkedLinearIssueOrganizationUrlKey: item.linearOrganizationUrlKey,
    compareBaseRef: reviewStart?.compareBaseRef,
    options: {
      executionHostId: args.executionHostId,
      ...(linkedWorkItem ? { linkedWorkItem } : {}),
      ...(args.agent ? { agentStartedLater: args.agent } : {}),
      ...pickCheckedSetupApproval(args.confirmedSetup)
    }
  })
}
