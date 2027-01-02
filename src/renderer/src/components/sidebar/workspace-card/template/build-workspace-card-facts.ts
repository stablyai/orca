import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getExecutionHostHealthLabel } from '@/runtime/hosts/display/runtime-host-copy'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getReadonlyWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorktreeCardProperty } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type {
  WorkspaceCardFacts,
  WorkspaceCardShowOptions
} from '../../../../../../shared/workspace-cards/workspace-card-facts'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'

const showOptionsCache = new WeakMap<readonly WorktreeCardProperty[], WorkspaceCardShowOptions>()

// Why cached: every card shares one properties array, so the toggles are built once per change.
export function workspaceCardShowOptions(
  cardProps: readonly WorktreeCardProperty[]
): WorkspaceCardShowOptions {
  const cached = showOptionsCache.get(cardProps)
  if (cached) {
    return cached
  }
  const has = (property: WorktreeCardProperty): boolean => cardProps.includes(property)
  const show: WorkspaceCardShowOptions = {
    status: has('status'),
    unread: has('unread'),
    ci: has('ci'),
    branch: has('branch'),
    issue: has('issue'),
    linearIssue: has('linear-issue'),
    jiraIssue: has('jira-issue'),
    pr: has('pr'),
    automation: has('automation'),
    cli: has('cli'),
    comment: has('comment'),
    ports: has('ports'),
    inlineAgents: has('inline-agents'),
    host: has('host')
  }
  showOptionsCache.set(cardProps, show)
  return show
}

function workerLineHostLabel(card: WorktreeCardController, runtimeHost: boolean): string | null {
  const { lineOwnerHostId, worktree, repo } = card
  if (!card.compactLine || !lineOwnerHostId || repo?.connectionId) {
    return null
  }
  if (runtimeHost) {
    return card.runtimeHostId !== lineOwnerHostId && !card.isRuntimeDisconnected
      ? card.runtimeHostLabel
      : null
  }
  // Missing host data does not establish that the worker runs on this desktop.
  return lineOwnerHostId !== LOCAL_EXECUTION_HOST_ID &&
    (worktree.hostId ?? card.parsedRepoHost?.id) === LOCAL_EXECUTION_HOST_ID &&
    !isPairedWebClientWindow()
    ? getExecutionHostHealthLabel('local')
    : null
}

/** Projects the card controller into the documented fact model a template reads. */
export function buildWorkspaceCardFacts(card: WorktreeCardController): WorkspaceCardFacts {
  const { worktree, repo, hoverReview } = card
  const attachments = getReadonlyWorkspaceAttachments(worktree)
  let nonReviewCount = 0
  let reviewAttachmentCount = 0
  for (let index = 0; index < attachments.length; index += 1) {
    if (attachments[index].type === 'issue') {
      nonReviewCount += 1
    } else {
      reviewAttachmentCount += 1
    }
  }
  const runtimeHost =
    !repo?.connectionId && (card.parsedRepoHost?.kind === 'runtime' || Boolean(card.runtimeHostId))
  return {
    ws: {
      id: worktree.id,
      name: worktree.displayName,
      title: card.visibleCardTitle,
      kind: card.isFolder ? 'folder' : 'git',
      isThread: card.isThread,
      path: worktree.path,
      branch: card.branch,
      identity: card.identityDisplay ?? null,
      isMain: worktree.isMainWorktree,
      isSparse: worktree.isSparse === true,
      detachedHead: card.detachedHeadDisplay !== null,
      isPinned: worktree.isPinned,
      isUnread: worktree.isUnread,
      isDeleting: card.isDeleting,
      isRenaming: card.titleRenaming,
      hasRenameError:
        typeof worktree.firstAgentMessageRenameError === 'string' &&
        worktree.firstAgentMessageRenameError.length > 0,
      removalError: worktree.removalError || null,
      comment: worktree.comment
    },
    repo: repo ? { id: repo.id, name: repo.displayName, ssh: Boolean(repo.connectionId) } : null,
    host: {
      kind: repo?.connectionId ? 'ssh' : runtimeHost ? 'runtime' : 'local',
      contextLabel: card.hostContextLabel || null,
      runtimeDisconnected: card.isRuntimeDisconnected
    },
    git: {
      conflictOperation: card.conflictOperation ?? null,
      remoteBranchConflict: card.remoteBranchConflict
        ? {
            remote: card.remoteBranchConflict.remote,
            branch: card.remoteBranchConflict.branchName
          }
        : null,
      cacheTimerActive: card.cacheStartedAt != null
    },
    review: hoverReview
      ? {
          provider: hoverReview.provider,
          number: hoverReview.number,
          title: hoverReview.title,
          state: hoverReview.state ?? null,
          status: hoverReview.status ?? null,
          url: hoverReview.url ?? null
        }
      : null,
    checks: {
      total: card.reviewChecks.total,
      passing: card.reviewChecks.passed,
      failing: card.reviewChecks.failed,
      pending: card.reviewChecks.pending
    },
    links: {
      count: attachments.length,
      nonReviewCount,
      hasReview: reviewAttachmentCount > 0 || card.statusLaneReview != null,
      issue: Boolean(card.hoverIssue),
      linearIssue: Boolean(card.hoverLinearIssue),
      jiraIssue: Boolean(card.hoverJiraIssue)
    },
    provenance: {
      automation: Boolean(worktree.automationProvenance),
      cli: Boolean(worktree.cliProvenance),
      bot: Boolean(card.metaBot)
    },
    ports: { count: card.workspacePorts.length },
    agents: { count: card.inlineAgentRows.length },
    lineage: {
      childCount: card.lineageChildCount,
      collapsed: card.lineageCollapsed,
      toggleable: card.showLineageChildChip
    },
    place: {
      isActive: card.isActive,
      inPinnedSection: card.inPinnedSection,
      hideRepoBadge: card.hideRepoBadge === true,
      showProjectName: card.showProjectName === true,
      showProjectNameBadge: card.showProjectNameBadge === true,
      affiliateList: card.affiliateListMode,
      deleteQuickAction: card.showDeleteQuickAction,
      compactLine: card.compactLine,
      ...(card.threadRows ? { listsThreads: true } : {}),
      ...(card.tab ? { tab: true } : {}),
      lineHostLabel: workerLineHostLabel(card, runtimeHost),
      windowMarkerLabel: card.windowMarkerLabel ?? card.windowMarkerOwnerKey ?? null
    },
    options: {
      style: card.newCardStyleV2
        ? 'v2'
        : card.newCardStyle
          ? 'new'
          : card.compactCards
            ? 'compact'
            : 'classic',
      show: workspaceCardShowOptions(card.cardProps),
      detailsRow: card.newCardStyleV2 ? true : card.settings?.worktreeCardDetailsRow !== false,
      projectBadge: card.settings?.worktreeCardProjectBadge !== false,
      projectName: card.settings?.worktreeCardProjectName !== false,
      agentRows: card.agentActivityDisplayMode === 'compact' ? 'compact' : 'full'
    },
    env: { projectGroups: card.hasProjectGroups }
  }
}
