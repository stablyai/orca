import { pickApprovedSetupHashes } from '../../../../../../shared/worktree/creation/approved-setup-hashes'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitHubPrStartPoint } from '../../../../../../shared/worktree/types'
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
  readonly prStart?: GitHubPrStartPoint
  readonly executionHostId?: ExecutionHostId
  readonly agent: TuiAgent | null
}) {
  const { store, item, itemType, itemNumber, prStart } = args
  return store.createWorktree({
    repoId: args.repoId,
    name: args.workspaceName,
    baseBranch: args.resolvedBaseBranch,
    setupDecision: args.setupDecision,
    telemetrySource: args.telemetrySource,
    displayName: args.displayName,
    linkedIssue: itemType === 'issue' && itemNumber ? itemNumber : undefined,
    linkedPR: itemType === 'pr' && itemNumber ? itemNumber : undefined,
    pushTarget: prStart?.pushTarget,
    linkedLinearIssue: item.linearIdentifier,
    branchNameOverride: prStart?.branchNameOverride,
    linkedGitLabMR: itemType === 'mr' && itemNumber ? itemNumber : undefined,
    linkedGitLabIssue: gitLabIssueNumber({ ...item, type: itemType, number: itemNumber }),
    linkedLinearIssueWorkspaceId: item.linearWorkspaceId,
    linkedLinearIssueOrganizationUrlKey: item.linearOrganizationUrlKey,
    compareBaseRef: prStart?.compareBaseRef,
    options: {
      executionHostId: args.executionHostId,
      ...(args.agent ? { agentStartedLater: args.agent } : {}),
      ...pickApprovedSetupHashes(args.confirmedSetup)
    }
  })
}
