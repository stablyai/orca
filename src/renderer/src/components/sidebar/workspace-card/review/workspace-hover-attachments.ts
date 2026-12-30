import type { WorkspaceAttachment, Worktree } from '../../../../../../shared/worktree/types'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import { getProvenWorkspaceReferenceIdentity } from '../../../../../../shared/workspace-attachments/workspace-reference-identity'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getActiveWorkspaceReviewKey } from '@/lib/workspace/references/worktree-attachment-editing'
import type {
  WorktreeCardDetailsHoverProps,
  WorktreeCardIssueDisplay,
  WorktreeCardLinearIssueDisplay,
  WorktreeCardJiraIssueDisplay
} from '../metadata/worktree-card-meta-types'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import {
  matchWorkspaceReferenceReview,
  type WorkspaceReferenceDetails,
  type WorkspaceReferenceDetailsMap
} from '@/lib/workspace/references/workspace-reference-details'

type LiveDetails = {
  issue?: WorktreeCardIssueDisplay | null
  linearIssue?: WorktreeCardLinearIssueDisplay | null
  jiraIssue?: WorktreeCardJiraIssueDisplay | null
  review: WorktreeCardPrDisplay | null
}

export function getWorkspaceHoverAttachments(
  workspace: Worktree,
  details: LiveDetails,
  referenceDetails?: WorkspaceReferenceDetailsMap
): {
  items: WorkspaceAttachment[]
  activeKey: string | null
  storedItems: WorkspaceAttachment[]
  /** Per item: whether it is the card's own review, issue or task, enriched from live details. */
  liveMatched: boolean[]
} {
  const items = getWorkspaceAttachments(workspace)
  const liveMatched: boolean[] = []
  const matches = (item: WorkspaceAttachment): boolean => {
    if (item.provider === 'github' && item.type === 'issue') {
      return item.number === details.issue?.number
    }
    if (item.provider === 'linear') {
      return (item.identifier ?? item.linearIdentifier) === details.linearIssue?.identifier
    }
    if (item.provider === 'jira') {
      return (item.identifier ?? item.jiraIdentifier) === details.jiraIssue?.identifier
    }
    // A link saved without a URL is the live review only if the review it loaded is the same one.
    return (
      item.type !== 'issue' &&
      details.review != null &&
      item.provider === details.review.provider &&
      item.number === details.review.number &&
      isStoredLinkForReview(item, details.review, referenceDetails)
    )
  }
  const enriched = items.map((item) => {
    const live =
      item.provider === 'github' && item.type === 'issue'
        ? details.issue
        : item.provider === 'linear'
          ? details.linearIssue
          : item.provider === 'jira'
            ? details.jiraIssue
            : details.review
    const sameReference =
      matches(item) &&
      live &&
      (!item.url || item.url === live.url) &&
      items.filter(
        (candidate) =>
          candidate.provider === item.provider &&
          candidate.type === item.type &&
          matches(candidate) &&
          (!candidate.url || candidate.url === live.url)
      ).length === 1
    liveMatched.push(Boolean(sameReference))
    return sameReference
      ? {
          ...item,
          title: item.title || (item.type === 'issue' || live.url ? live.title : undefined),
          url: item.url || live.url || undefined
        }
      : item
  })
  const legacyActive = getActiveWorkspaceReviewKey(workspace)
  const selected = items.find((item) => getWorkspaceAttachmentKey(item) === legacyActive)
  const candidates = selected
    ? items.filter(
        (item) =>
          item.provider === selected.provider &&
          item.type === selected.type &&
          item.number === selected.number
      )
    : []
  const sourceMatches = candidates.filter((item) => item.url && item.url === details.review?.url)
  const active =
    candidates.length > 1 ? (sourceMatches.length === 1 ? sourceMatches[0] : undefined) : selected
  const activeIndex = active ? items.indexOf(active) : -1
  const activeItem = enriched[activeIndex]
  return {
    items: enriched,
    storedItems: items,
    liveMatched,
    activeKey:
      parseWorkspaceKey(workspace.id)?.type === 'folder' || !activeItem
        ? null
        : getWorkspaceAttachmentKey(activeItem)
  }
}

export type WorkspaceLinkedItemRow = {
  item: WorkspaceAttachment
  /** The saved link behind the row, if any; `item` may carry a live URL that changes its key. */
  storedItem?: WorkspaceAttachment
  key: string
  url: string | undefined
  detail: WorkspaceReferenceDetails | undefined
  /** The review whose live state and checks this row shows, when one applies to it. */
  live: WorktreeCardPrDisplay | null
  /** The card's own issue or task this row is, with the state the card already loaded. */
  liveTask: WorktreeCardIssueDisplay | WorktreeCardLinearIssueDisplay | null
}

export function getWorkspaceLinkedItemRows(
  workspace: Worktree,
  details: LiveDetails,
  referenceDetails: WorkspaceReferenceDetailsMap | undefined
): WorkspaceLinkedItemRow[] {
  const { items, activeKey, storedItems, liveMatched } = getWorkspaceHoverAttachments(
    workspace,
    details,
    referenceDetails
  )
  const review = details.review
  // Why: references are stored in link order; surfaces list the newest first.
  return items
    .map((item, index) => {
      const key = getWorkspaceAttachmentKey(item)
      const storedItem = storedItems[index]
      const detail = referenceDetails?.[getWorkspaceAttachmentKey(storedItem)]
      const live =
        detail?.review ??
        (key === activeKey &&
        review?.provider === item.provider &&
        review.number === item.number &&
        (!item.url || review.url === item.url)
          ? review
          : null)
      const liveTask = !liveMatched[index]
        ? null
        : item.provider === 'github' && item.type === 'issue'
          ? (details.issue ?? null)
          : item.provider === 'linear'
            ? (details.linearIssue ?? null)
            : null
      return { item, storedItem, key, url: item.url || detail?.url, detail, live, liveTask }
    })
    .toReversed()
}

function liveReviewItem(review: WorktreeCardPrDisplay): WorkspaceAttachment | null {
  if (!review.url || review.provider === 'unsupported') {
    return null
  }
  return {
    provider: review.provider,
    type: review.provider === 'gitlab' ? 'mr' : 'pr',
    number: review.number,
    title: review.title,
    url: review.url
  }
}

/** Whether a stored link names this review; URL casing that the forge ignores does not split them. */
export function isStoredLinkForReview(
  storedItem: WorkspaceAttachment,
  review: WorktreeCardPrDisplay,
  details?: WorkspaceReferenceDetailsMap
): boolean {
  // Loaded details may establish identity only when the saved link has no proof of its own.
  const loaded =
    storedItem.url || getProvenWorkspaceReferenceIdentity(storedItem) !== undefined
      ? undefined
      : details?.[getWorkspaceAttachmentKey(storedItem)]
  const loadedUrl = loaded?.review?.url || loaded?.url
  const item = loadedUrl ? { ...storedItem, url: loadedUrl } : storedItem
  return matchWorkspaceReferenceReview(item, review)
}

/** The card's live review as a hover row when no stored link names it, so both stay reachable. */
export function getUnstoredLiveReviewRow(
  items: readonly WorkspaceAttachment[],
  review: WorktreeCardPrDisplay | null | undefined,
  details?: WorkspaceReferenceDetailsMap
): WorkspaceLinkedItemRow | null {
  const item = review ? liveReviewItem(review) : null
  if (!review || !item || items.some((stored) => isStoredLinkForReview(stored, review, details))) {
    return null
  }
  return {
    item,
    key: getWorkspaceAttachmentKey(item),
    url: item.url,
    detail: undefined,
    live: review,
    liveTask: null
  }
}

/** Whether a hover card lists the linked items, or only the one review or task it was given. */
export function showsAttachmentCollection(
  { workspace, referenceDetails, ...live }: Omit<WorktreeCardDetailsHoverProps, 'children'>,
  linkedItems: WorktreeCardDetailsHoverProps['linkedItems']
): boolean {
  const attachments = getWorkspaceAttachments(workspace ?? {})
  if (!linkedItems) {
    return false
  }
  if (linkedItems !== true) {
    return attachments.some((item) => (item.type === 'issue') === (linkedItems === 'tasks'))
  }
  return (
    attachments.length > 1 ||
    (attachments.length === 1 &&
      ((!live.issue && !live.linearIssue && !live.jiraIssue && !live.review) ||
        // A stored review that is not the live one stays listed beside it.
        (attachments[0].type !== 'issue' &&
          getUnstoredLiveReviewRow(attachments, live.review, referenceDetails) !== null)))
  )
}
