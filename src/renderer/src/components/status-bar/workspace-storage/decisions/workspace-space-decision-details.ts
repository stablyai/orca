import { WORKSPACE_ATTACHMENT_NUMBER_SLOTS } from '#shared/workspace-attachments/workspace-attachment-legacy'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { MigrationUnsupportedPtyEntry } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GitStatusResult } from '#shared/git/status/git-status-types'
import type { HostedReviewCache } from '@/store/slices/hosted-review/hosted-review-cache-state'
import { isCachedMergedBranchPRCurrentForWorktree } from '@/lib/workspace/references/worktree-card-pr-display'
import type { Repo } from '#shared/repository/repo-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '#shared/worktree/types'
import { isGitHubPRSuppressed } from '#shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceSpaceWorktree } from '#shared/workspace-disk-space/workspace-space-types'
import { branchDisplayName } from '../../../sidebar/workspace-card/identity/worktree-branch-display'
import { findRepoOfWorktree } from '../../../../store/repos/repo-host-identity'
import { getHostedReviewCacheKey } from '../../../../store/slices/hosted-review/hosted-review-cache-identity'
import { issueCacheKey as getIssueCacheKey } from '../../../../store/github/cache/cache-identity'
import { countWorkspaceSpaceActiveAgents } from '../manager/workspace-space-presentation'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'
import { getWorkspaceSpaceBranchLabel } from '../workspace-space-format'
import { formatHostedReviewLabel } from '../../resources/hosted-review-label'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getWorktreeGitHubIssueRepository } from '#shared/worktree/github-issue-repository'
import { isActiveSidebarWorkspace } from '#shared/sidebar-list/selection/active-workspace'

export type WorkspaceSpaceGitStatus = Pick<
  GitStatusResult,
  'branch' | 'head' | 'upstreamStatus' | 'didHitLimit'
> & {
  scanGeneration: number | null
  checkout?: Partial<Pick<Worktree, 'branch' | 'head' | 'instanceId'>> & {
    worktree: WorkspaceSpaceWorktree
  }
  changedFileCount: number | null
  entries?: GitStatusResult['entries']
}

export type WorkspaceDecisionDetails = {
  isActive: boolean
  canOpenWorkspace: boolean
  terminalTabCount: number
  liveTerminalCount: number
  activeAgentCount: number
  openEditorFileCount: number
  dirtyEditorBufferCount: number
  browserTabCount: number
  hasFolderOwner?: boolean
  changedFileCount: number | null
  changedFileCountTruncated?: boolean
  inspectedBranch?: string
  branchStatus: string | null
  reviewLabel: string | null
  issueLabel: string | null
  /** Cache key of the shown linked issue; changes when the link or its owning host changes. */
  issueCacheKey: string | null
  linearIssueLabel: string | null
}

export type WorkspaceDecisionInputs = {
  scanGeneration: number | null
  worktreeRecord?: Worktree
  repos: readonly Repo[]
  tabsByWorktree: Record<string, readonly TerminalTab[]>
  ptyIdsByTabId: Record<string, string[]>
  agentStatusByPaneKey: AcceptedAgentStatuses
  migrationUnsupportedByPtyId: Record<string, MigrationUnsupportedPtyEntry>
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>
  openFiles: readonly { id: string; worktreeId: string; isDirty: boolean }[]
  editorDrafts: Record<string, string>
  browserTabsByWorktree: Record<string, unknown[]>
  gitStatusByWorktreeIdentity: ReadonlyMap<string, WorkspaceSpaceGitStatus>
  hostedReviewCache: HostedReviewCache
  issueCache: Record<string, { data?: { number: number; title: string; state: string } | null }>
  linearIssueCache: Record<
    string,
    { data?: { identifier: string; title: string; state?: { name: string } } | null }
  >
  settings: Parameters<typeof getHostedReviewCacheKey>[2]
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  now: number
}

function countLiveTerminals(
  tabs: readonly TerminalTab[],
  ptyIdsByTabId: Record<string, string[]>
): number {
  return tabs.filter((tab) => (ptyIdsByTabId[tab.id]?.length ?? 0) > 0).length
}

export function matchesWorkspaceCheckout(
  checkout: WorkspaceSpaceGitStatus['checkout'],
  record: Worktree | undefined
): boolean {
  return (
    !checkout ||
    (checkout.branch === record?.branch &&
      checkout.head === record?.head &&
      checkout.instanceId === record?.instanceId)
  )
}

export function workspaceBranchOnly({
  branch,
  scanGeneration,
  checkout
}: WorkspaceSpaceGitStatus): WorkspaceSpaceGitStatus {
  return { branch, scanGeneration, checkout, changedFileCount: null }
}

function getWorkspaceGitStatus(
  worktree: WorkspaceSpaceWorktree,
  repo: Repo | undefined,
  inputs: WorkspaceDecisionInputs
): WorkspaceSpaceGitStatus | undefined {
  if (!repo || repo.path !== worktree.repoPath || isFolderRepo(repo)) {
    return undefined
  }
  const status = inputs.gitStatusByWorktreeIdentity.get(getWorkspaceSpaceWorktreeIdentity(worktree))
  if (!status || status.scanGeneration !== inputs.scanGeneration) {
    return undefined
  }
  const record = inputs.worktreeRecord
  if (status.changedFileCount !== null && matchesWorkspaceCheckout(status.checkout, record)) {
    return status
  }
  // A new commit invalidates counts, but the filtered row must stay mounted to refresh on hover.
  return record &&
    status.branch === record.branch &&
    status.checkout?.instanceId === record.instanceId
    ? workspaceBranchOnly(status)
    : undefined
}

function getBranchStatus(
  worktree: WorkspaceSpaceWorktree,
  gitStatus: WorkspaceSpaceGitStatus | undefined,
  t: Translate = translate
): string | null {
  if (
    worktree.isFolder ||
    !gitStatus?.branch ||
    (!worktree.isMainWorktree && gitStatus.branch !== worktree.branch)
  ) {
    return null
  }
  const status = gitStatus.upstreamStatus
  if (!status?.hasUpstream) {
    return null
  }
  if (status.ahead === 0 && status.behind === 0) {
    return t(
      'auto.components.status.bar.workspaceSpaceDecision.syncedWithUpstream',
      'Synced with upstream'
    )
  }
  if (status.ahead > 0 && status.behind > 0) {
    return t(
      'auto.components.status.bar.workspaceSpaceDecision.aheadAndBehind',
      '{{ahead}} ahead, {{behind}} behind',
      {
        ahead: status.ahead,
        behind: status.behind
      }
    )
  }
  return status.ahead > 0
    ? t('auto.components.status.bar.workspaceSpaceDecision.ahead', '{{ahead}} ahead', {
        ahead: status.ahead
      })
    : t('auto.components.status.bar.workspaceSpaceDecision.behind', '{{behind}} behind', {
        behind: status.behind
      })
}

function getReviewLabel(
  worktree: WorkspaceSpaceWorktree,
  inputs: WorkspaceDecisionInputs,
  repo: Repo | undefined,
  ownerExecutionHostId: ExecutionHostId | null,
  inspectedBranch: string | undefined,
  inspectedHead: string | undefined,
  t?: Translate
): string | null {
  const workspaceRecord = inputs.worktreeRecord
  const recordedBranch = workspaceRecord && branchDisplayName(workspaceRecord.branch)
  const branch = inspectedBranch
    ? branchDisplayName(inspectedBranch)
    : (recordedBranch ?? inspectedBranch ?? getWorkspaceSpaceBranchLabel(worktree, t))
  const reviewCacheKey =
    ownerExecutionHostId && branch
      ? getHostedReviewCacheKey(
          worktree.repoPath,
          branch,
          inputs.settings,
          worktree.repoId,
          repo?.connectionId,
          ownerExecutionHostId,
          repo !== null && repo !== undefined
        )
      : null
  const entry = reviewCacheKey ? inputs.hostedReviewCache[reviewCacheKey] : undefined
  const cachedHostedReview = entry?.data
  const switched = inspectedBranch && branch !== recordedBranch
  const github = (cachedHostedReview?.provider ?? 'github') === 'github'
  // Only an explicit link survives detaching from the reviewed branch.
  if (
    cachedHostedReview &&
    (!switched ||
      entry.linkedReviewHintKey === '' ||
      (github && entry.branchLookupGitHubPRNumber === cachedHostedReview.number)) &&
    (!inspectedBranch ||
      !github ||
      cachedHostedReview.state !== 'merged' ||
      (!switched && workspaceRecord?.linkedPR === cachedHostedReview.number) ||
      isCachedMergedBranchPRCurrentForWorktree(cachedHostedReview, {
        head: inspectedHead ?? ''
      })) &&
    (inspectedBranch !== '' ||
      WORKSPACE_ATTACHMENT_NUMBER_SLOTS.some(
        ([slot, provider, type]) =>
          type !== 'issue' &&
          provider === (cachedHostedReview.provider ?? 'github') &&
          workspaceRecord?.[slot] === cachedHostedReview.number
      )) &&
    !(
      cachedHostedReview.provider === 'github' &&
      workspaceRecord &&
      isGitHubPRSuppressed(workspaceRecord, cachedHostedReview.number)
    )
  ) {
    return formatHostedReviewLabel(cachedHostedReview, t)
  }
  const linkedPR = switched ? null : workspaceRecord?.linkedPR
  return linkedPR ? `PR #${linkedPR}` : null
}

/** The linked GitHub issue as shown, and where its details are stored. */
function describeLinkedIssue(
  inputs: WorkspaceDecisionInputs,
  repo: Repo | undefined,
  ownerExecutionHostId: ExecutionHostId | null
): Pick<WorkspaceDecisionDetails, 'issueLabel' | 'issueCacheKey'> {
  const workspaceRecord = inputs.worktreeRecord
  const linkedIssue = workspaceRecord?.linkedIssue ?? null
  const issueCacheKey =
    linkedIssue && repo && workspaceRecord
      ? getIssueCacheKey({
          repoPath: repo.path,
          repoId: repo.id,
          issueNumber: linkedIssue,
          settings: inputs.settings,
          connectionId: repo.connectionId,
          executionHostId: ownerExecutionHostId,
          hasRepoOwner: true,
          ownerRepo: getWorktreeGitHubIssueRepository(workspaceRecord)
        })
      : null
  const issue = issueCacheKey ? inputs.issueCache[issueCacheKey]?.data : null
  const issueLabel = linkedIssue
    ? issue
      ? `#${issue.number} ${issue.state}: ${issue.title}`
      : `#${linkedIssue}`
    : null
  return { issueLabel, issueCacheKey }
}

function getLinearIssueLabel(inputs: WorkspaceDecisionInputs): string | null {
  const linkedLinearIssue = inputs.worktreeRecord?.linkedLinearIssue ?? null
  if (!linkedLinearIssue) {
    return null
  }
  const linearIssue =
    inputs.linearIssueCache[`selected::${linkedLinearIssue}`]?.data ??
    inputs.linearIssueCache[linkedLinearIssue]?.data
  if (!linearIssue) {
    return linkedLinearIssue
  }
  const state = linearIssue.state?.name ? ` ${linearIssue.state.name}` : ''
  return `${linearIssue.identifier}${state}: ${linearIssue.title}`
}

export function getWorkspaceDecisionDetails(
  worktree: WorkspaceSpaceWorktree,
  inputs: WorkspaceDecisionInputs,
  t?: Translate
): WorkspaceDecisionDetails {
  const hostId =
    worktree.executionHostId ?? (worktree.isRemote ? undefined : LOCAL_EXECUTION_HOST_ID)
  const workspaceRecord = inputs.worktreeRecord
  const tabs = inputs.tabsByWorktree[worktree.worktreeId] ?? []
  const openFiles = inputs.openFiles.filter((file) => file.worktreeId === worktree.worktreeId)
  const dirtyEditorBufferCount = openFiles.filter(
    (file) => file.isDirty || inputs.editorDrafts[file.id] !== undefined
  ).length
  const repo = hostId && findRepoOfWorktree(inputs.repos, { repoId: worktree.repoId, hostId })
  const gitStatus = getWorkspaceGitStatus(worktree, repo, inputs)
  const inspectedBranch = worktree.isFolder ? undefined : gitStatus?.branch
  const ownerExecutionHostId = repo?.executionHostId ?? hostId ?? null
  const reviewLabel = getReviewLabel(
    worktree,
    inputs,
    repo,
    ownerExecutionHostId,
    worktree.isMainWorktree ? inspectedBranch : undefined,
    gitStatus?.head,
    t
  )
  const { issueLabel, issueCacheKey } = describeLinkedIssue(inputs, repo, ownerExecutionHostId)
  const linearIssueLabel = getLinearIssueLabel(inputs)

  return {
    isActive: isActiveSidebarWorkspace(
      {
        id: worktree.worktreeId,
        hostId,
        runtimeOwnerEnvironmentId: workspaceRecord?.runtimeOwnerEnvironmentId
      },
      {
        worktreeId: inputs.activeWorktreeId,
        hostId: inputs.activeWorkspaceExecutionHostId
      }
    ),
    canOpenWorkspace: workspaceRecord !== undefined,
    terminalTabCount: tabs.length,
    liveTerminalCount: countLiveTerminals(tabs, inputs.ptyIdsByTabId),
    activeAgentCount: countWorkspaceSpaceActiveAgents({
      worktreeId: worktree.worktreeId,
      tabs,
      agentStatusByPaneKey: inputs.agentStatusByPaneKey,
      migrationUnsupportedByPtyId: inputs.migrationUnsupportedByPtyId,
      runtimePaneTitlesByTabId: inputs.runtimePaneTitlesByTabId,
      ptyIdsByTabId: inputs.ptyIdsByTabId,
      now: inputs.now
    }),
    openEditorFileCount: openFiles.length,
    dirtyEditorBufferCount,
    browserTabCount: inputs.browserTabsByWorktree[worktree.worktreeId]?.length ?? 0,
    hasFolderOwner: worktree.isFolder || (!!repo && isFolderRepo(repo)),
    changedFileCount: gitStatus?.changedFileCount ?? null,
    changedFileCountTruncated: gitStatus?.didHitLimit,
    inspectedBranch,
    branchStatus: getBranchStatus(worktree, gitStatus, t),
    reviewLabel,
    issueLabel,
    issueCacheKey,
    linearIssueLabel
  }
}
