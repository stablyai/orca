import React from 'react'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { hasComment, hasWorktreeCardDetails } from '../metadata/WorktreeCardMetaBadges'
import { useWorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import { preloadCommentMarkdown } from '../../../comment-markdown/comment-markdown-lazy'
import { useActivityThreadHoverCardIntent } from '@/components/activity/thread-preview/activity-thread-hover-card-intent'
import type * as WorktreeCardHoverContentModule from './WorktreeCardHoverContent'
import { getUnstoredLiveReviewRow } from '../review/workspace-hover-attachments'

const loadWorktreeCardHoverContent = (): Promise<typeof WorktreeCardHoverContentModule> =>
  import('./WorktreeCardHoverContent')

const LazyWorktreeCardHoverContent = lazyWithRetry(
  () =>
    loadWorktreeCardHoverContent().then((module) => ({
      default: module.WorktreeCardHoverContent
    })),
  { reloadKey: 'worktree-card-hover-content' }
)

export function WorktreeCardDetailsHover({
  children,
  openDelay = 250,
  closeDelay = 120,
  hoverControl,
  linkedItems = true,
  onWorkspaceTitleEditingChange,
  ...content
}: WorktreeCardDetailsHoverProps): React.JSX.Element {
  const { workspace, referenceDetails, issue, linearIssue, jiraIssue, review, comment } = content
  const internalHoverControl = useWorktreeCardDetailsHoverControl()
  const detailsHoverControl = hoverControl ?? internalHoverControl
  const { hoverOpen, contextMenuOpen, handleHoverOpenChange, trackPointer } = detailsHoverControl
  const [workspaceTitleEditing, setWorkspaceTitleEditing] = React.useState(false)
  const pendingWorkspaceTitleCloseRef = React.useRef(false)
  const handleWorkspaceTitleEditingChange = React.useCallback(
    (editing: boolean): void => {
      setWorkspaceTitleEditing(editing)
      onWorkspaceTitleEditingChange?.(editing)
      if (!editing && pendingWorkspaceTitleCloseRef.current) {
        pendingWorkspaceTitleCloseRef.current = false
        handleHoverOpenChange(false)
      }
    },
    [handleHoverOpenChange, onWorkspaceTitleEditingChange]
  )
  const handleEffectiveHoverOpenChange = React.useCallback(
    (next: boolean): void => {
      if (!next && workspaceTitleEditing) {
        pendingWorkspaceTitleCloseRef.current = true
        return
      }
      pendingWorkspaceTitleCloseRef.current = false
      handleHoverOpenChange(next)
    },
    [handleHoverOpenChange, workspaceTitleEditing]
  )
  // Same rest-to-peek intent as agent activity rows so passing pointers don't flash the card.
  const hoverIntent = useActivityThreadHoverCardIntent({
    open: hoverOpen || workspaceTitleEditing,
    onOpenChange: handleEffectiveHoverOpenChange,
    openDelay
  })
  const attachments = getWorkspaceAttachments(workspace ?? {})
  const linkedItemsFilter =
    linkedItems === 'reviews' || linkedItems === 'tasks' ? linkedItems : undefined
  const showAttachmentCollection = Boolean(
    linkedItems &&
    (linkedItemsFilter
      ? attachments.some((item) =>
          linkedItemsFilter === 'reviews' ? item.type !== 'issue' : item.type === 'issue'
        )
      : attachments.length > 1 ||
        (attachments.length === 1 &&
          ((!issue && !linearIssue && !jiraIssue && !review) ||
            // A stored review that is not the live one stays listed beside it.
            (attachments[0].type !== 'issue' &&
              getUnstoredLiveReviewRow(attachments, review, referenceDetails) !== null))))
  )
  const effectiveOpen = workspaceTitleEditing || (!contextMenuOpen && hoverOpen)
  const hasOpenedHover = useLatchedOpen(effectiveOpen)

  if (
    !content.branchName &&
    !content.workspaceTitle &&
    !workspace?.path &&
    attachments.length === 0 &&
    !hasWorktreeCardDetails(content) &&
    !content.autoNameFailure &&
    !content.ports?.length
  ) {
    return children
  }

  return (
    <HoverCard
      open={effectiveOpen}
      onOpenChange={hoverIntent.onOpenChange}
      openDelay={0}
      closeDelay={closeDelay}
    >
      <HoverCardTrigger
        asChild
        {...hoverIntent.triggerHandlers}
        onPointerEnter={(event) => {
          hoverIntent.triggerHandlers.onPointerEnter(event)
          if (event.pointerType !== 'touch' && event.buttons === 0) {
            trackPointer(true)
          }
          void loadWorktreeCardHoverContent().catch(() => {})
          if (hasComment(comment)) {
            preloadCommentMarkdown()
          }
        }}
        onPointerLeave={() => {
          hoverIntent.triggerHandlers.onPointerLeave()
          trackPointer(false)
        }}
      >
        {children}
      </HoverCardTrigger>
      {hasOpenedHover ? (
        <React.Suspense fallback={null}>
          <LazyWorktreeCardHoverContent
            {...content}
            open={effectiveOpen}
            onWorkspaceTitleEditingChange={handleWorkspaceTitleEditingChange}
            detailsHoverControl={detailsHoverControl}
            showAttachmentCollection={showAttachmentCollection}
            linkedItemsFilter={linkedItemsFilter}
          />
        </React.Suspense>
      ) : null}
    </HoverCard>
  )
}
