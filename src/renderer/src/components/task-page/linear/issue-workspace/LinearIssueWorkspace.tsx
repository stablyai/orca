import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import React, { useCallback, useEffect, useMemo } from 'react'
import * as VisuallyHidden from 'radix-ui/visually-hidden'

import { LinearIssueTextEditor } from '@/components/task-page/linear/issue-workspace/LinearIssueTextEditor'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { findLinearIssueWorkspaceAttachment } from '@/lib/work-items/linear/linear-issue-workspace-attachment'
import { openLinearIssueWorkspaceOrStart } from '@/lib/work-items/linear/linear-issue-workspace-open'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useAppStore } from '@/store/index'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { useTranslate } from '@/i18n/use-translate'
import { LinearIssueActivity } from './linear-issue-activity'
import { LinearIssueSubIssues } from './linear-issue-sub-issues'
import { useLinearIssueWorkspaceDetail } from './linear-issue-workspace-detail-state'
import {
  LinearIssueWorkspaceHeader,
  type LinearIssuePosition
} from './linear-issue-workspace-header'
import { LinearIssueWorkspaceSidebar } from './linear-issue-workspace-sidebar'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

type LinearIssueWorkspaceProps = {
  issue: LinearIssue | null
  onUse: (issue: LinearIssue) => void
  onOpenIssue: (issue: LinearIssue) => void
  onClose: () => void
  variant?: 'sheet' | 'page'
  backLabel?: string
  issuePosition?: LinearIssuePosition | null
  sourceContext?: TaskSourceContext | null
}

type LinearIssueWorkspaceIssueProps = Omit<
  LinearIssueWorkspaceProps,
  'issue' | 'variant' | 'backLabel'
> & {
  issue: LinearIssue
  variant: 'sheet' | 'page'
  backLabel: string
  requestKey: string
}

function LinearIssueWorkspaceIssue({
  issue,
  onUse,
  onOpenIssue,
  onClose,
  variant,
  backLabel,
  issuePosition,
  sourceContext,
  requestKey
}: LinearIssueWorkspaceIssueProps): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((state) => state.settings)
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const allWorktrees = useAllWorktrees()
  const folderWorkspaces = useAppStore((state) => selectFolderWorkspaces(state))
  // Why stamps: the open action ranks by live activity, so the label must name the same workspace.
  const worktreeActivityStamps = useAppStore((state) => state.worktreeActivityStamps)
  const folderActivityStamps = useAppStore((state) => state.folderActivityStamps)
  const attachmentWorkspaces = useMemo(
    () =>
      withWorkspaceActivityStamps(
        [...allWorktrees, ...folderWorkspaces.map(folderWorkspaceToWorktree)],
        { worktreeActivityStamps, folderActivityStamps }
      ),
    [allWorktrees, folderWorkspaces, worktreeActivityStamps, folderActivityStamps]
  )
  const detail = useLinearIssueWorkspaceDetail({ issue, providerSettings, requestKey })
  const attachedWorkspace = useMemo(
    () => findLinearIssueWorkspaceAttachment(attachmentWorkspaces, detail.displayed),
    [attachmentWorkspaces, detail.displayed]
  )
  const attachedWorkspaceLabel = attachedWorkspace
    ? getWorktreeAttachmentLabel(attachedWorkspace)
    : null

  const handleUseIssue = useCallback((): void => {
    onUse(detail.displayed)
  }, [detail.displayed, onUse])

  const handleOpenOrUseIssue = useCallback((): void => {
    openLinearIssueWorkspaceOrStart(detail.displayed, () => onUse(detail.displayed))
  }, [detail.displayed, onUse])

  // Page-mode keyboard navigation: Esc returns to list/board; [ / ] steps to previous/next issue.
  useEffect(() => {
    if (variant !== 'page') {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const target = event.target instanceof HTMLElement ? event.target : null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest(
            '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'
          ))
      ) {
        return
      }
      if (document.querySelector('[role="dialog"]')) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === '[' && issuePosition?.onPrev) {
        event.preventDefault()
        issuePosition.onPrev()
      } else if (event.key === ']' && issuePosition?.onNext) {
        event.preventDefault()
        issuePosition.onNext()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [issuePosition, onClose, variant])

  const content = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-editor-surface">
      <LinearIssueWorkspaceHeader
        issue={detail.displayed}
        comments={detail.comments}
        issueLoading={detail.issueLoading}
        attachedWorkspace={attachedWorkspace !== null}
        variant={variant}
        backLabel={backLabel}
        issuePosition={issuePosition}
        onClose={onClose}
        onOpenOrUseIssue={handleOpenOrUseIssue}
        onUseIssue={handleUseIssue}
      />
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto scrollbar-sleek lg:grid-cols-[minmax(0,1fr)_280px] lg:overflow-hidden">
        <main className="min-w-0 px-6 py-5 lg:h-full lg:overflow-y-auto lg:px-8 lg:scrollbar-sleek">
          <div className="mx-auto max-w-3xl">
            <LinearIssueTextEditor issue={detail.displayed} sourceContext={sourceContext} />
            <LinearIssueSubIssues
              issue={detail.displayed}
              onOpenIssue={onOpenIssue}
              sourceContext={sourceContext}
            />
            <LinearIssueActivity
              issue={detail.displayed}
              comments={detail.comments}
              commentsLoading={detail.commentsLoading}
              commentsError={detail.commentsError}
              onRetryComments={detail.retryComments}
              onCommentAdded={detail.handleCommentAdded}
              sourceContext={sourceContext}
            />
          </div>
        </main>
        <LinearIssueWorkspaceSidebar
          issue={detail.displayed}
          editState={detail.editState}
          attachedWorkspaceLabel={attachedWorkspaceLabel}
          onOpenAttachedWorkspace={handleOpenOrUseIssue}
          sourceContext={sourceContext}
        />
      </div>
    </div>
  )

  if (variant === 'page') {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-editor-surface">
        {content}
      </div>
    )
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(92vw,1180px)] sm:max-w-[1180px]"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <VisuallyHidden.Root asChild>
          <SheetTitle>
            {detail.displayed.title ??
              t('auto.components.LinearIssueWorkspace.61f424f8ca', 'Linear issue')}
          </SheetTitle>
        </VisuallyHidden.Root>
        <VisuallyHidden.Root asChild>
          <SheetDescription>
            {t(
              'auto.components.LinearIssueWorkspace.ad5dec37b7',
              'Preview, edit, and start work from the selected issue.'
            )}
          </SheetDescription>
        </VisuallyHidden.Root>
        {content}
      </SheetContent>
    </Sheet>
  )
}

export default function LinearIssueWorkspace({
  issue,
  onUse,
  onOpenIssue,
  onClose,
  variant = 'sheet',
  backLabel = 'Back',
  issuePosition,
  sourceContext
}: LinearIssueWorkspaceProps): React.JSX.Element {
  const settings = useAppStore((state) => state.settings)
  if (!issue) {
    if (variant === 'page') {
      return <div className="flex h-full min-h-0 flex-col overflow-hidden bg-editor-surface" />
    }
    return <Sheet open={false} onOpenChange={(open) => !open && onClose()} />
  }
  const requestKey = `${sourceContext?.hostId ?? settings?.activeRuntimeEnvironmentId ?? 'local'}:${issue.workspaceId ?? 'selected'}:${issue.id}`
  return (
    <LinearIssueWorkspaceIssue
      key={requestKey}
      issue={issue}
      onUse={onUse}
      onOpenIssue={onOpenIssue}
      onClose={onClose}
      variant={variant}
      backLabel={backLabel}
      issuePosition={issuePosition}
      sourceContext={sourceContext}
      requestKey={requestKey}
    />
  )
}
