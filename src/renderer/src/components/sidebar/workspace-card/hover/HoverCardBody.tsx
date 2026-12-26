import React from 'react'
import { Info, Pencil, StickyNote } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { CommentMarkdownAsync } from '../../../comment-markdown/comment-markdown-lazy'
import {
  WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR,
  WorktreeContextMenuPortalScope
} from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import type { WorktreeCardDetailsHoverControl } from '../details/worktree-card-details-hover-state'
import { WorktreeTitleInlineRename } from '../identity/WorktreeTitleInlineRename'
import { hasComment } from '../metadata/WorktreeCardMetaBadges'
import { MetadataActionIcon } from '../metadata/WorktreeCardMetadataControls'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import { WorktreeCardLinkedReviewActions } from '../review/WorktreeCardReviewActions'
import { WorktreeCardTaskActions } from '../review/WorktreeCardTaskDetailSection'
import { getWorktreeCardTaskActions } from '../review/worktree-card-task-actions'
import { useWslHostOffForRepo } from '../review/use-wsl-host-off-review'
import type { WorkspaceLinkedItemRow } from '../review/workspace-hover-attachments'
import { WslMoveStayedWorkspaceText } from '../../../wsl-move/WslMoveStayedWorkspaceNotice'
import { useStayedWorkspace } from '../../../wsl-move/wsl-move-stayed-workspace-store'
import { HoverCardAgentLines } from './HoverCardAgentLines'
import { HoverCardOriginLines } from './HoverCardOriginLines'
import { HoverCardPortLine } from './HoverCardPortLine'
import { HoverCardReferenceLine } from './HoverCardReferenceLine'
import { isSameName } from './hover-agent-lines'
import { HoverCardCopyIcon, HoverCardGlyph, HoverCardLineAction } from './hover-card-line'
import { getHoverReferences, type HoverReferenceSource } from './hover-references'

const LazyWorktreeCardAutoNameFailureSection = lazyWithRetry(
  () =>
    import('../details/WorktreeCardAutoNameFailureSection').then((module) => ({
      default: module.WorktreeCardAutoNameFailureSection
    })),
  { reloadKey: 'worktree-card-auto-name-failure-section' }
)

const TITLE = 'text-[13px] leading-5 font-semibold text-foreground'

export type HoverCardBodyProps = Omit<
  WorktreeCardDetailsHoverProps,
  'children' | 'openDelay' | 'closeDelay' | 'hoverControl' | 'linkedItems'
> &
  Pick<HoverReferenceSource, 'showAttachmentCollection' | 'linkedItemsFilter'> & {
    detailsHoverControl: WorktreeCardDetailsHoverControl
  }

/** The name, where it lives, then one line per thing. Mounted only while the card is open. */
export function HoverCardBody({
  onOpenLink,
  ...props
}: HoverCardBodyProps & {
  onOpenLink: (url: string, event: React.MouseEvent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { workspace, repo, ports = [], portTarget, comment, detailsHoverControl } = props
  const { closeHover, handleIssueMenuOpenChange, handleReviewMenuOpenChange } = detailsHoverControl
  const { onManageLinks, onUnlinkReview, onOpenAutomation, onOpenAutomationRun } = props
  const menuScope = React.useContext(WorktreeContextMenuPortalScope)
  const hostOff = useWslHostOffForRepo(repo)
  const stayed = useStayedWorkspace(workspace?.id, { withClosed: true })
  const title = props.workspaceTitle || props.branchName
  const taskActions = getWorktreeCardTaskActions(closeHover, props)
  const dismissing = (handler: ((event: React.MouseEvent) => void) | undefined) =>
    handler &&
    ((event: React.MouseEvent) => {
      closeHover()
      handler(event)
    })
  const manageLinks = dismissing(onManageLinks)

  const referenceActions = (row: WorkspaceLinkedItemRow): React.JSX.Element => {
    if (row.item.type === 'issue') {
      return (
        <WorktreeCardTaskActions
          item={row.item}
          url={row.url}
          isCardTask={Boolean(row.liveTask)}
          actions={taskActions}
          onOpenChange={handleIssueMenuOpenChange}
        />
      )
    }
    // An unstored live row can only be hidden by GitHub's suppression; others have no link to drop.
    const canUnlink =
      !props.showAttachmentCollection || row.storedItem || row.live?.provider === 'github'
    return (
      <WorktreeCardLinkedReviewActions
        item={row.item}
        review={row.live}
        onOpenChange={handleReviewMenuOpenChange}
        onOpenInOrca={props.onOpenReviewInOrca}
        onUnlink={onUnlinkReview && canUnlink ? () => onUnlinkReview(row.storedItem) : undefined}
        closeHover={closeHover}
      />
    )
  }

  const lines = (
    <div
      className="flex min-w-0 flex-col empty:hidden"
      {...{ [WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR]: menuScope ?? undefined }}
    >
      {props.autoNameFailure ? (
        <React.Suspense fallback={null}>
          <div className="py-1">
            <LazyWorktreeCardAutoNameFailureSection failure={props.autoNameFailure} />
          </div>
        </React.Suspense>
      ) : null}
      {stayed ? (
        <div className="flex gap-2 py-1 text-xs leading-4">
          <HoverCardGlyph>
            <Info className="size-3.5" />
          </HoverCardGlyph>
          <div className="min-w-0 flex-1">
            <WslMoveStayedWorkspaceText workspace={stayed} />
          </div>
        </div>
      ) : null}
      {title && workspace ? (
        <HoverCardAgentLines workspace={workspace} cardTitle={title} closeHover={closeHover} />
      ) : null}
      {getHoverReferences(props, { cardTitle: title, hostOff, t }).map(({ row, ...reference }) => (
        <HoverCardReferenceLine
          key={row.key}
          row={row}
          {...reference}
          actions={referenceActions(row)}
          onOpenLink={onOpenLink}
          onManageLinks={manageLinks}
        />
      ))}
      {portTarget
        ? ports.map((port) => (
            <HoverCardPortLine key={port.id} port={port} runtimeTarget={portTarget} />
          ))
        : null}
      {hasComment(comment) ? (
        <div className="group/line flex gap-2 py-1">
          <HoverCardGlyph>
            <StickyNote className="size-3.5" />
          </HoverCardGlyph>
          <CommentMarkdownAsync
            content={comment ?? ''}
            className="min-w-0 flex-1 break-words text-xs leading-4 text-foreground [&_.comment-md-p+.comment-md-p]:mt-1 [&_.comment-md-p]:block"
            // Mirrors remark-breaks so the fallback keeps the note's line count.
            fallbackClassName="whitespace-pre-wrap"
          />
          {props.onEditComment ? (
            <HoverCardLineAction>
              <MetadataActionIcon
                label={t('auto.components.sidebar.WorktreeCardMeta.c7fa72ead0', 'Edit notes')}
                className="size-5"
                onClick={props.onEditComment}
              >
                <Pencil className="size-3" />
              </MetadataActionIcon>
            </HoverCardLineAction>
          ) : null}
        </div>
      ) : null}
      <HoverCardOriginLines
        automationProvenance={props.automationProvenance}
        bot={props.bot}
        cliProvenance={props.cliProvenance}
        cardTitle={title}
        onOpenAutomation={dismissing(onOpenAutomation)}
        onOpenAutomationRun={dismissing(onOpenAutomationRun)}
      />
    </div>
  )

  if (!title) {
    return <div className="-my-1 leading-4">{lines}</div>
  }
  return (
    <div className="flex flex-col gap-1 leading-4">
      <div>
        {props.workspaceTitle && props.onRenameWorkspaceTitle ? (
          <WorktreeTitleInlineRename
            displayName={title}
            renameFrom={props.renameFrom}
            disabled={props.workspaceTitleRenameDisabled}
            editingPresentation="field"
            wrapTitle
            className={cn('min-w-0 flex-1 cursor-text', TITLE)}
            editingClassName="-mx-1.5 min-w-0 flex-1 cursor-text text-[13px] leading-5"
            onEditingChange={props.onWorkspaceTitleEditingChange}
            onRename={props.onRenameWorkspaceTitle}
          />
        ) : (
          <div className={cn('min-w-0 flex-1 break-words', TITLE)}>{title}</div>
        )}
        {props.workItem ? (
          <div className="break-words text-muted-foreground">
            {t('bots.workers.itemLine', 'Item #{{number}} · {{title}}', {
              number: props.workItem.number,
              title: props.workItem.title
            })}
          </div>
        ) : null}
        <PlaceLine
          project={repo?.displayName}
          name={workspace?.displayName}
          branch={props.branchName}
          title={title}
        />
      </div>
      {lines}
    </div>
  )
}

/** "harbor · mudskipper-1207": the project, then the names the title does not already say. */
function PlaceLine({
  project,
  name,
  branch,
  title
}: {
  project: string | undefined
  name: string | undefined
  branch: string | undefined
  title: string
}): React.JSX.Element | null {
  const shownName = isSameName(name, title) || isSameName(name, branch) ? undefined : name
  const shownBranch = isSameName(branch, title) ? undefined : branch
  const { copyText, status } = useClipboardTextCopyFeedback(branch ?? '')
  const place = [project, shownName, shownBranch].filter(Boolean).join(' · ')
  if (!place) {
    return null
  }
  return (
    <div className="group/line flex items-start gap-1 text-muted-foreground">
      <span className="min-w-0 [overflow-wrap:anywhere]">{place}</span>
      {branch ? (
        <HoverCardCopyIcon
          value={branch}
          copied={status === 'copied'}
          onCopy={() => void copyText()}
        />
      ) : null}
    </div>
  )
}
