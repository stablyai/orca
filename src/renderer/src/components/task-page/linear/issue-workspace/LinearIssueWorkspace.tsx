import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import React, { useCallback, useMemo } from 'react'
import * as VisuallyHidden from 'radix-ui/visually-hidden'

import { LinearIssueTextEditor } from '@/components/task-page/linear/issue-workspace/LinearIssueTextEditor'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import {
  findLinearIssueWorkspaceAttachment,
  normalizeLinearIdentifier
} from '@/lib/work-items/linear/linear-issue-workspace-attachment'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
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
import { LinearIssueWorkspaceHeader } from './linear-issue-workspace-header'
import { LinearIssueWorkspaceSidebar } from './linear-issue-workspace-sidebar'
import { useShallow } from 'zustand/react/shallow'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

type LinearIssueWorkspaceProps = {
  issue: LinearIssue | null
  onUse: (issue: LinearIssue) => void
  onOpenIssue: (issue: LinearIssue) => void
  onClose: () => void
  variant?: 'sheet' | 'page'
  backLabel?: string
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
  sourceContext,
  requestKey
}: LinearIssueWorkspaceIssueProps): React.JSX.Element {
  const t = useTranslate()
  const defaultHost = useAppStore(useShallow((state) => defaultScopeHost(state.settings)))
  const providerSettings = sourceContext ?? defaultHost
  const allWorktrees = useAllWorktrees()
  const folderWorkspaces = useAppStore((state) => selectFolderWorkspaces(state))
  const detail = useLinearIssueWorkspaceDetail({ issue, providerSettings, requestKey })
  const matchingWorkspaces = useMemo(() => {
    const identifier = normalizeLinearIdentifier(detail.displayed.identifier)
    if (!identifier) {
      return []
    }
    return [...allWorktrees, ...folderWorkspaces.map(folderWorkspaceToWorktree)].filter(
      (worktree) =>
        !worktree.isArchived &&
        !isWorktreeRetiredByRemoval(worktree) &&
        getWorkspaceAttachments(worktree).some(
          (item) =>
            item.provider === 'linear' &&
            normalizeLinearIdentifier(item.identifier ?? item.linearIdentifier) === identifier
        )
    )
  }, [allWorktrees, folderWorkspaces, detail.displayed.identifier])
  // Why stamps: the open action ranks multiple matches by live activity, so only tie-break when >1 workspace matches.
  const attachedWorkspaceId = useAppStore((state) => {
    if (matchingWorkspaces.length === 0) {
      return null
    }
    if (matchingWorkspaces.length === 1) {
      return findLinearIssueWorkspaceAttachment(matchingWorkspaces, detail.displayed)?.id ?? null
    }
    const stamped = withWorkspaceActivityStamps(matchingWorkspaces, {
      worktreeActivityStamps: state.worktreeActivityStamps,
      folderActivityStamps: state.folderActivityStamps
    })
    return findLinearIssueWorkspaceAttachment(stamped, detail.displayed)?.id ?? null
  })
  const attachedWorkspace = useMemo(
    () =>
      attachedWorkspaceId
        ? (matchingWorkspaces.find((worktree) => worktree.id === attachedWorkspaceId) ?? null)
        : null,
    [matchingWorkspaces, attachedWorkspaceId]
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

  const content = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <LinearIssueWorkspaceHeader
        issue={detail.displayed}
        issueLoading={detail.issueLoading}
        attachedWorkspace={attachedWorkspace !== null}
        variant={variant}
        backLabel={backLabel}
        onClose={onClose}
        onOpenOrUseIssue={handleOpenOrUseIssue}
        onUseIssue={handleUseIssue}
      />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <div className="mx-auto grid w-full grid-cols-1 gap-10 px-7 py-10 lg:grid-cols-[minmax(0,1fr)_320px] lg:px-10 xl:px-12">
          <main className="min-w-0">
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
          </main>
          <LinearIssueWorkspaceSidebar
            issue={detail.displayed}
            comments={detail.comments}
            editState={detail.editState}
            attachedWorkspaceLabel={attachedWorkspaceLabel}
            onOpenAttachedWorkspace={handleOpenOrUseIssue}
            sourceContext={sourceContext}
          />
        </div>
      </div>
    </div>
  )

  if (variant === 'page') {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-border/50 bg-background shadow-sm">
        {content}
      </div>
    )
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(92vw,1180px)] bg-background p-0 sm:max-w-[1180px]"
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
  sourceContext
}: LinearIssueWorkspaceProps): React.JSX.Element {
  const hostEnvId = useAppStore((state) => state.settings?.activeRuntimeEnvironmentId)
  if (!issue) {
    if (variant === 'page') {
      return (
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-border/50 bg-background shadow-sm" />
      )
    }
    return <Sheet open={false} onOpenChange={(open) => !open && onClose()} />
  }
  const requestKey = `${sourceContext?.hostId ?? hostEnvId ?? 'local'}:${issue.workspaceId ?? 'selected'}:${issue.id}`
  return (
    <LinearIssueWorkspaceIssue
      key={requestKey}
      issue={issue}
      onUse={onUse}
      onOpenIssue={onOpenIssue}
      onClose={onClose}
      variant={variant}
      backLabel={backLabel}
      sourceContext={sourceContext}
      requestKey={requestKey}
    />
  )
}
