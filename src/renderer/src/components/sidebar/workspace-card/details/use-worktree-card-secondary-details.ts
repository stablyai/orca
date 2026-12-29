import { useAppStoreFields } from '@/store/use-app-store-keys'
import React, { useCallback } from 'react'
import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import type { WorkspaceAttachmentMutation } from '../../../../../../shared/workspace-attachments/workspace-attachment-mutation'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import { buildWorkspaceAttachmentEdits } from '@/lib/workspace/references/worktree-attachment-editing'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import {
  getReadonlyWorkspaceAttachments,
  getWorkspaceAttachments,
  hasWorkspaceAttachments
} from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { toast } from 'sonner'

import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { openLinkedUrlInWorkspaceBrowser } from './worktree-card-linked-url-open'
import { hasWorktreeCardDetails } from '../metadata/WorktreeCardMetaBadges'
import { usePromptCacheCountdownStartedAt } from '../activity/CacheTimer'
import { useIsWorktreePickingSendTarget } from '../activity/use-worktree-agent-send-targets'
import { useWorktreeAgentExpansionState } from '../activity/worktree-card-agents-expansion-state'
import { useWorktreeAgentRows } from '../activity/useWorktreeAgentRows'
import { useUnarchivedAgentRows } from '../../threads/unified/unarchived-agent-rows'
import type { WorktreeCardSecondaryDetailsInputs } from './worktree-card-secondary-details-inputs'
import { useWorktreeBot } from '@/components/bots/workspaces/use-worktree-bot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import { selectWorktreeAgentOrchestrationIndex } from '@/runtime/agent-orchestration/worktree-agent-orchestration-index'
import { hasUnsettledOrchestrationDispatch } from '#shared/agent-status/contracts/agent-status-types'

export function useWorktreeCardSecondaryDetails({
  worktree,
  repo,
  statusPrDisplay,
  showStatus,
  showIssue,
  showLinearIssue,
  showJiraIssue,
  showPR,
  showAutomation,
  showCli,
  showBot = true,
  showComment,
  showPorts,
  issueDisplay,
  linearIssue,
  linearIssueDisplay,
  jiraIssueDisplay,
  prDisplay,
  linkedGitLabMR,
  linkedBitbucketPR,
  linkedAzureDevOpsPR,
  linkedGiteaPR,
  newCardStyle,
  newCardStyleV2,
  compactCards,
  cardDetails,
  agentActivityDisplayMode,
  workspacePorts,
  openTaskPage,
  updateWorktreeMeta,
  settings
}: WorktreeCardSecondaryDetailsInputs) {
  // Why: unread lives in the left status lane, so the Status toggle owns both the dot/PR slot and unread emphasis.
  const showUnreadEmphasis = showStatus && worktree.isUnread
  const hoverIssue = issueDisplay
  const hoverLinearIssue = linearIssueDisplay
  const hoverJiraIssue = jiraIssueDisplay
  const hoverReview = prDisplay
  const statusLaneReview = statusPrDisplay ?? hoverReview
  const hoverComment = worktree.comment
  const metaIssue = showIssue ? hoverIssue : null
  const metaLinearIssue = showLinearIssue ? hoverLinearIssue : null
  const metaJiraIssue = showJiraIssue ? hoverJiraIssue : null
  const metaReview = showPR ? hoverReview : null
  const metaAutomationProvenance = showAutomation ? worktree.automationProvenance : null
  const metaCliProvenance = showCli ? worktree.cliProvenance : null
  const showBotOwner = useAppStoreFields(
    ['settings', 'orcaProfileAuthStatus', 'hideBotCreatedWorkspaces'],
    ({ hideBotCreatedWorkspaces, ...state }) =>
      // Bot workspaces list under Projects when the filter is off or the Bots section is hidden.
      selectBotsEnabled(state) && (hideBotCreatedWorkspaces === false || !selectBotsListed(state))
  )
  const metaBot = useWorktreeBot(
    worktree,
    showBot && showBotOwner && settings?.botsEnabled !== false
  )
  const hasActiveWorker = useAppStoreFields(
    [
      'agentStatusByPaneKey',
      'runtimeAgentOrchestrationByPaneKey',
      'tabsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (state) => {
      const record = selectWorktreeAgentOrchestrationIndex(state).get(worktree.id)
      return record ? Object.values(record).some(hasUnsettledOrchestrationDispatch) : false
    }
  )
  const metaComment = showComment ? hoverComment : null
  const showInlineAgentList = cardDetails.inlineAgents
  const inlineAgentRows = useUnarchivedAgentRows(
    worktree.id,
    useWorktreeAgentRows(worktree.id, newCardStyle || showInlineAgentList, worktree.hostId)
  )
  const canFoldInV2 =
    newCardStyleV2 &&
    showInlineAgentList &&
    agentActivityDisplayMode === 'compact' &&
    inlineAgentRows.length > 0
  const { compactRootListExpanded } = useWorktreeAgentExpansionState(
    worktree.id,
    worktree.hostId,
    canFoldInV2
  )
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktree.id, canFoldInV2)
  // Why: must match WorktreeCardAgentsGate's fold, which unfolds while picking a send target.
  const foldedInNewStyle = canFoldInV2 && !pickingSendTarget && !compactRootListExpanded
  const inlineAgentRowsVisible =
    showInlineAgentList &&
    agentActivityDisplayMode === 'compact' &&
    inlineAgentRows.length > 0 &&
    !foldedInNewStyle
  const showAggregateCacheTimer = !compactCards && !inlineAgentRowsVisible
  const handleOpenGitHubIssueInOrca = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      const issueUrl = hoverIssue && 'url' in hoverIssue ? hoverIssue.url : undefined
      if (!repo || !hoverIssue || !issueUrl) {
        return
      }
      const item: GitHubWorkItem = {
        id: issueUrl,
        type: 'issue',
        number: hoverIssue.number,
        title: hoverIssue.title,
        state: 'state' in hoverIssue ? (hoverIssue.state ?? 'open') : 'open',
        url: issueUrl,
        labels: 'labels' in hoverIssue ? (hoverIssue.labels ?? []) : [],
        updatedAt: new Date().toISOString(),
        author: null,
        repoId: repo.id
      }
      openTaskPage({ taskSource: 'github', preselectedRepoId: repo.id, openGitHubWorkItem: item })
    },
    [hoverIssue, openTaskPage, repo]
  )
  const handleOpenReviewInOrca = useCallback(
    (e: React.MouseEvent, review: WorktreeCardPrDisplay | null = hoverReview) => {
      e.stopPropagation()
      if (!repo || !review?.url || review.provider !== 'github') {
        return
      }
      const item: GitHubWorkItem = {
        id: review.url,
        type: 'pr',
        number: review.number,
        title: review.title,
        state: review.state ?? 'open',
        url: review.url,
        labels: [],
        updatedAt: 'updatedAt' in review ? review.updatedAt : new Date().toISOString(),
        author: null,
        headSha: 'headSha' in review ? review.headSha : undefined,
        repoId: repo.id
      }
      openTaskPage({ taskSource: 'github', preselectedRepoId: repo.id, openGitHubWorkItem: item })
    },
    [hoverReview, openTaskPage, repo]
  )
  const openLinkedUrlInBrowser = useCallback(
    (url: string): void => void openLinkedUrlInWorkspaceBrowser(worktree.id, url),
    [worktree.id]
  )
  const handleOpenIssueInBrowser = openLinkedUrlInBrowser
  const handleOpenReviewInBrowser = openLinkedUrlInBrowser
  const hoverReviewProvider = hoverReview?.provider
  const canUnlinkReview =
    hoverReviewProvider === 'github' ||
    (hoverReviewProvider === 'gitlab' && linkedGitLabMR !== null) ||
    (hoverReviewProvider === 'bitbucket' && linkedBitbucketPR !== null) ||
    (hoverReviewProvider === 'azure-devops' && linkedAzureDevOpsPR !== null) ||
    (hoverReviewProvider === 'gitea' && linkedGiteaPR !== null)
  const hasExplicitLinkedReview =
    (hoverReviewProvider === 'github' && worktree.linkedPR !== null) ||
    (hoverReviewProvider === 'gitlab' && linkedGitLabMR !== null) ||
    (hoverReviewProvider === 'bitbucket' && linkedBitbucketPR !== null) ||
    (hoverReviewProvider === 'azure-devops' && linkedAzureDevOpsPR !== null) ||
    (hoverReviewProvider === 'gitea' && linkedGiteaPR !== null)
  const handleUnlinkReview = useCallback(
    async (item?: WorkspaceAttachment) => {
      let updates: Partial<WorktreeMeta> & WorkspaceAttachmentMutation
      if (item) {
        const initial = getWorkspaceAttachments(worktree)
        const key = getWorkspaceAttachmentKey(item)
        const draft = initial.filter((entry) => getWorkspaceAttachmentKey(entry) !== key)
        updates = {
          ...buildWorkspaceAttachmentEdits({ initial, draft }),
          ...(item.provider === 'github' &&
          hoverReview?.provider === 'github' &&
          hoverReview.number === item.number &&
          (!item.url || item.url === hoverReview.url)
            ? { suppressedGitHubPR: item.number }
            : {})
        }
      } else {
        switch (hoverReview?.provider) {
          case 'github':
            updates = { linkedPR: null, suppressedGitHubPR: hoverReview.number }
            break
          case 'gitlab':
            updates = { linkedGitLabMR: null }
            break
          case 'bitbucket':
            updates = { linkedBitbucketPR: null }
            break
          case 'azure-devops':
            updates = { linkedAzureDevOpsPR: null }
            break
          case 'gitea':
            updates = { linkedGiteaPR: null }
            break
          case 'unsupported':
          case undefined:
            return
        }
      }
      const result = await updateWorktreeMeta(worktree.id, updates, {
        executionHostId: worktree.hostId ?? 'local'
      })
      if (!result.ok) {
        toast.error(result.error)
      }
    },
    [hoverReview, updateWorktreeMeta, worktree]
  )
  const handleOpenLinearIssueInOrca = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      if (!linearIssue) {
        return
      }
      openTaskPage({ taskSource: 'linear', openLinearIssue: linearIssue })
    },
    [linearIssue, openTaskPage]
  )
  // PR focused (v1) draws the PR in its status lane; v2 draws reviews beside the title; Classic lists it with details.
  const reviewInStatusLane = newCardStyle && !newCardStyleV2
  const hasDetailAttachments = newCardStyleV2
    ? getReadonlyWorkspaceAttachments(worktree).some((item) => item.type === 'issue')
    : hasWorkspaceAttachments(worktree)
  const hasDetails =
    hasDetailAttachments ||
    hasWorktreeCardDetails({
      issue: metaIssue,
      linearIssue: metaLinearIssue,
      jiraIssue: metaJiraIssue,
      review: newCardStyle ? null : metaReview,
      comment: metaComment,
      automationProvenance: metaAutomationProvenance,
      cliProvenance: metaCliProvenance,
      bot: metaBot,
      activeWorker: hasActiveWorker
    })
  const hasPorts = showPorts && workspacePorts.length > 0
  const cacheStartedAt = usePromptCacheCountdownStartedAt(worktree.id, showAggregateCacheTimer)
  // Reuse subscribed card settings to avoid another per-card listener on every store write.
  const cacheTtlMs = showAggregateCacheTimer ? (settings?.promptCacheTtlMs ?? 0) : 0

  return {
    showUnreadEmphasis,
    hoverIssue,
    hoverLinearIssue,
    hoverJiraIssue,
    hoverReview,
    statusLaneReview,
    hoverComment,
    metaIssue,
    metaLinearIssue,
    metaJiraIssue,
    metaReview,
    metaAutomationProvenance,
    metaCliProvenance,
    metaBot,
    hasActiveWorker,
    metaComment,
    showInlineAgentList,
    inlineAgentRows,
    handleOpenGitHubIssueInOrca,
    handleOpenIssueInBrowser,
    handleOpenReviewInOrca,
    canUnlinkReview,
    handleOpenReviewInBrowser,
    hasExplicitLinkedReview,
    handleUnlinkReview,
    handleOpenLinearIssueInOrca,
    reviewInStatusLane,
    hasDetails,
    hasPorts,
    cacheStartedAt,
    cacheTtlMs
  }
}
