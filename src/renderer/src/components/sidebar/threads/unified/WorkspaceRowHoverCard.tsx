import { Suspense, useEffect, type ReactElement } from 'react'
import { WorkspaceDetailsReader } from '@/components/activity/thread-preview/activity-thread-hover-card'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { useOpenThroughExit } from '@/hooks/use-open-through-exit'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { useWorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import { useTitleEditingHold } from '../../workspace-card/details/use-title-editing-hold'
import { identityHoverContent } from '../../workspace-card/details/worktree-card-details-items'
import {
  useWorktreeCardDetailsHoverControl,
  type WorktreeCardDetailsHoverControl
} from '../../workspace-card/details/worktree-card-details-hover-state'
import {
  LazyWorktreeCardHoverContent,
  loadWorktreeCardHoverContent
} from '../../workspace-card/details/WorktreeCardMeta'
import { branchDisplayName } from '../../workspace-card/identity/worktree-branch-display'
import { showsAttachmentCollection } from '../../workspace-card/review/workspace-hover-attachments'

type Workspace = {
  worktree: Worktree
  repo: Repo | undefined
  /** What the row calls it. */
  title: string
  /** The title names one of several tabs, and renaming would rename the workspace. */
  titleFixed?: boolean
}

/** The workspace card's details, over a workspace's row in the thread list. */
export function WorkspaceRowHoverCard({
  worktree,
  repo,
  title,
  titleFixed,
  children
}: Workspace & { children: ReactElement }): React.JSX.Element {
  const control = useWorktreeCardDetailsHoverControl()
  const { editing, onEditingChange, onOpenChange } = useTitleEditingHold(
    control.handleHoverOpenChange
  )
  const open = control.hoverOpen || editing
  const contentMounted = useOpenThroughExit(open)
  return (
    <ActivityThreadHoverCardRoot
      open={open}
      onOpenChange={onOpenChange}
      onPointerInside={control.trackPointer}
      trigger={children}
    >
      {contentMounted || control.detailsWanted ? (
        <WorkspaceDetails
          worktree={worktree}
          repo={repo}
          title={title}
          titleFixed={titleFixed}
          contentMounted={contentMounted}
          control={control}
          onTitleEditingChange={onEditingChange}
        />
      ) : null}
    </ActivityThreadHoverCardRoot>
  )
}

/** Mounted only around a hover: a card's state polls its linked issue. */
function WorkspaceDetails({
  worktree,
  repo,
  title,
  titleFixed,
  contentMounted,
  control,
  onTitleEditingChange
}: Workspace & {
  contentMounted: boolean
  control: WorktreeCardDetailsHoverControl
  onTitleEditingChange: (editing: boolean) => void
}): React.JSX.Element {
  const card = useWorktreeCardController({
    worktree,
    repo,
    isActive: false,
    isActiveSurface: false,
    activeSurfaceVariant: 'primary',
    isMultiSelected: false,
    revealHighlight: false,
    revealHighlightTone: 'default',
    nativeDragEnabled: false,
    inPinnedSection: false,
    contentIndent: 0,
    flushSurface: false,
    lineageChildCount: 0,
    lineageCollapsed: false,
    isLineageDropTarget: false,
    affiliateListMode: false,
    statusPrDisplay: null,
    compactLine: false
  })
  const { reportReferenceHoverOpen } = card
  const { detailsWanted } = control
  useEffect(() => {
    void loadWorktreeCardHoverContent().catch(() => {})
  }, [])
  useEffect(() => {
    if (!detailsWanted) {
      return
    }
    reportReferenceHoverOpen(true)
    return () => reportReferenceHoverOpen(false)
  }, [detailsWanted, reportReferenceHoverOpen])
  const branch = branchDisplayName(worktree.branch) || undefined
  const content = identityHoverContent(card, {
    branchName: branch,
    workspaceTitle: title.trim() || branch
  })
  return (
    <>
      {detailsWanted ? <WorkspaceDetailsReader worktree={worktree} repo={repo ?? null} /> : null}
      {contentMounted ? (
        <Suspense fallback={null}>
          <LazyWorktreeCardHoverContent
            {...content}
            onRenameWorkspaceTitle={titleFixed ? undefined : content.onRenameWorkspaceTitle}
            onWorkspaceTitleEditingChange={onTitleEditingChange}
            detailsHoverControl={control}
            showIdentityHeader={Boolean(content.branchName || content.workspaceTitle)}
            showAttachmentCollection={showsAttachmentCollection(content, true)}
          />
        </Suspense>
      ) : null}
    </>
  )
}
