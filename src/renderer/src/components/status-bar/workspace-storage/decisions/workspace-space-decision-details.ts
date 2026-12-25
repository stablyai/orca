import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { MigrationUnsupportedPtyEntry } from '../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { branchDisplayName } from '../../../sidebar/workspace-card/identity/worktree-branch-display'
import { findRepoForHost } from '../../../../store/repos/repo-host-identity'
import { getHostedReviewCacheKey } from '../../../../store/slices/hosted-review/hosted-review-cache-identity'
import { issueCacheKey as getIssueCacheKey } from '../../../../store/github/cache/cache-identity'
import { countWorkspaceSpaceActiveAgents } from '../manager/workspace-space-presentation'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'
import { getWorkspaceSpaceBranchLabel } from '../workspace-space-format'
import { formatHostedReviewLabel } from '../../resources/hosted-review-label'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getWorktreeGitHubIssueRepository } from '../../../../../../shared/worktree/github-issue-repository'

export type WorkspaceDecisionDetails = {
  isActive: boolean
  canOpenWorkspace: boolean
  terminalTabCount: number
  liveTerminalCount: number
  activeAgentCount: number
  openEditorFileCount: number
  dirtyEditorBufferCount: number
  browserTabCount: number
  changedFileCount: number | null
  branchStatus: string | null
  reviewLabel: string | null
  issueLabel: string | null
  /** Cache key of the shown linked issue; changes when the link or its owning host changes. */
  issueCacheKey: string | null
  linearIssueLabel: string | null
}

export type WorkspaceDecisionInputs = {
  repoMap: ReadonlyMap<string, Repo>
  worktreeMap: ReadonlyMap<string, Worktree>
  worktreeRecord?: Worktree
  /** False for a same-ID row on another host: this window's tabs and browser tabs are not its own. */
  ownsWindowState?: boolean
  repos?: readonly Repo[]
  tabsByWorktree: Record<string, readonly TerminalTab[]>
  ptyIdsByTabId: Record<string, string[]>
  agentStatusByPaneKey: AcceptedAgentStatuses
  migrationUnsupportedByPtyId: Record<string, MigrationUnsupportedPtyEntry>
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>
  openFiles: readonly {
    id: string
    worktreeId: string
    isDirty: boolean
    sourceControlOwnerHostId?: ExecutionHostId
  }[]
  editorDrafts: Record<string, string>
  browserTabsByWorktree: Record<string, unknown[]>
  gitStatusByWorktree: Record<string, readonly unknown[]>
  gitStatusByWorktreeIdentity?: ReadonlyMap<string, readonly { path: string }[]>
  remoteStatusesByWorktree: Record<string, { hasUpstream: boolean; ahead: number; behind: number }>
  hostedReviewCache: Record<
    string,
    {
      data?: {
        number: number
        state: string
        status: string
        title: string
        provider?: HostedReviewProvider
      } | null
    }
  >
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

function getBranchStatus(
  status: { hasUpstream: boolean; ahead: number; behind: number } | undefined,
  t: Translate = translate
): string | null {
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

export function getWorkspaceDecisionDetails(
  worktree: WorkspaceSpaceWorktree,
  inputs: WorkspaceDecisionInputs,
  t?: Translate
): WorkspaceDecisionDetails {
  const candidateWorkspaceRecord =
    inputs.worktreeRecord ?? inputs.worktreeMap.get(worktree.worktreeId)
  const workspaceRecord =
    candidateWorkspaceRecord &&
    (!worktree.executionHostId || candidateWorkspaceRecord.hostId === worktree.executionHostId)
      ? candidateWorkspaceRecord
      : undefined
  const ownsWindowState = inputs.ownsWindowState !== false
  const tabs = ownsWindowState ? (inputs.tabsByWorktree[worktree.worktreeId] ?? []) : []
  const openFiles = inputs.openFiles.filter((file) => file.worktreeId === worktree.worktreeId)
  const dirtyEditorBufferCount = openFiles.filter(
    (file) => file.isDirty || inputs.editorDrafts[file.id] !== undefined
  ).length
  const gitEntries = inputs.gitStatusByWorktreeIdentity
    ? inputs.gitStatusByWorktreeIdentity.get(getWorkspaceSpaceWorktreeIdentity(worktree))
    : inputs.gitStatusByWorktree[worktree.worktreeId]
  const branch = workspaceRecord
    ? branchDisplayName(workspaceRecord.branch)
    : getWorkspaceSpaceBranchLabel(worktree, t)
  const repo = inputs.repos
    ? findRepoForHost(inputs.repos, worktree.repoId, {
        hostId: worktree.executionHostId,
        settings: inputs.settings
      })
    : inputs.repoMap.get(worktree.repoId)
  const ownerExecutionHostId = repo?.executionHostId ?? worktree.executionHostId ?? null
  const reviewCacheKey = getHostedReviewCacheKey(
    worktree.repoPath,
    branch,
    inputs.settings,
    worktree.repoId,
    repo?.connectionId,
    ownerExecutionHostId,
    repo !== null && repo !== undefined
  )
  const cachedHostedReview = inputs.hostedReviewCache[reviewCacheKey]?.data
  const hostedReview =
    cachedHostedReview?.provider === 'github' &&
    workspaceRecord &&
    isGitHubPRSuppressed(workspaceRecord, cachedHostedReview.number)
      ? null
      : cachedHostedReview
  const linkedPR = workspaceRecord?.linkedPR ?? null
  const reviewLabel =
    hostedReview !== undefined && hostedReview !== null
      ? formatHostedReviewLabel(hostedReview, t)
      : linkedPR
        ? `PR #${linkedPR}`
        : null
  const linkedIssue = workspaceRecord?.linkedIssue ?? null
  const issueCacheKey =
    linkedIssue && repo && workspaceRecord
      ? getIssueCacheKey(
          repo.path,
          repo.id,
          linkedIssue,
          inputs.settings,
          repo.connectionId,
          ownerExecutionHostId,
          true,
          getWorktreeGitHubIssueRepository(workspaceRecord)
        )
      : null
  const issue = issueCacheKey ? inputs.issueCache[issueCacheKey]?.data : null
  const issueLabel = linkedIssue
    ? issue
      ? `#${issue.number} ${issue.state}: ${issue.title}`
      : `#${linkedIssue}`
    : null
  const linkedLinearIssue = workspaceRecord?.linkedLinearIssue ?? null
  const linearIssue = linkedLinearIssue
    ? (inputs.linearIssueCache[`selected::${linkedLinearIssue}`]?.data ??
      inputs.linearIssueCache[linkedLinearIssue]?.data)
    : null
  const linearIssueLabel = linkedLinearIssue
    ? linearIssue
      ? `${linearIssue.identifier}${
          linearIssue.state?.name ? ` ${linearIssue.state.name}` : ''
        }: ${linearIssue.title}`
      : linkedLinearIssue
    : null

  return {
    isActive:
      inputs.activeWorktreeId === worktree.worktreeId &&
      (inputs.activeWorkspaceExecutionHostId === null ||
        inputs.activeWorkspaceExecutionHostId === worktree.executionHostId),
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
    browserTabCount: ownsWindowState
      ? (inputs.browserTabsByWorktree[worktree.worktreeId]?.length ?? 0)
      : 0,
    changedFileCount: gitEntries ? gitEntries.length : null,
    branchStatus: getBranchStatus(inputs.remoteStatusesByWorktree[worktree.worktreeId], t),
    reviewLabel,
    issueLabel,
    issueCacheKey,
    linearIssueLabel
  }
}
