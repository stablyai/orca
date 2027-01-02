import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { CircleDot, ExternalLink, GitMerge, LoaderCircle, RefreshCw, Send, X } from 'lucide-react'
import * as VisuallyHidden from 'radix-ui/visually-hidden'
import { SendToBotMenuItem, TaskStartSplit } from '@/components/bots/send-to-bot/TaskStartSplit'
import { gitlabSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle
} from '@/components/ui/sheet'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { normalizeGitLabLabels, StateBadge } from './gitlab-item-dialog-parts'
import { GitLabConversationTab } from './gitlab-conversation-tab'
import { GitLabDescriptionTab } from './gitlab-description-tab'
import { GitLabFilesTab } from './gitlab-files-tab'
import { GitLabPipelineTab } from './gitlab-pipeline-tab'
import type { GitLabDetailsEditing } from './use-gitlab-details-editing'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import type { GitLabPipelineActions } from './use-gitlab-pipeline-actions'
import type { GitLabPrimaryActions } from './use-gitlab-primary-actions'
import type { GitLabReviewActions } from './use-gitlab-review-actions'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

type Props = {
  item: GitLabWorkItem | null
  onClose: () => void
  onCreateWorkspace?: (item: GitLabWorkItem) => void
  state: GitLabItemDialogState
  detailsEditing: GitLabDetailsEditing
  pipelineActions: GitLabPipelineActions
  primaryActions: GitLabPrimaryActions
  reviewActions: GitLabReviewActions
  handleRefresh: () => void
  updateCommentDraft: (value: string) => void
}

export function GitLabItemDialogView({
  item,
  onClose,
  onCreateWorkspace,
  state,
  detailsEditing,
  pipelineActions,
  primaryActions,
  reviewActions,
  handleRefresh,
  updateCommentDraft
}: Props) {
  const t = useTranslate()
  // Closed, the sheet stays mounted, and must not start the bot listing.
  const hasReachableBot = useHasReachableBot(useBotsEnabled() && item !== null)
  const { actionInFlight, commentDraft, commentSubmitting, details, error, loading } = state
  const Icon = item?.type === 'mr' ? GitMerge : CircleDot
  const prefix = item?.type === 'mr' ? '!' : '#'
  const isMR = item?.type === 'mr'
  // Why: details belong to this item (reset on switch) and a reread after a write is newer than the list row.
  const visibleState = details?.item.state ?? item?.state
  // GitLab closes drafts like any open MR; only merging waits for Ready.
  const canClose = isMR && (visibleState === 'opened' || visibleState === 'draft')
  const canReopen = isMR && visibleState === 'closed'
  const canMerge = isMR && visibleState === 'opened'
  const visibleTitle = details?.item.title || item?.title || ''
  const visibleLabels = normalizeGitLabLabels(details?.item.labels ?? item?.labels ?? [])
  const field = useCommentField(commentDraft)

  return (
    <Sheet open={item !== null} onOpenChange={(open) => !open && onClose()}>
      {/* Why: the sheet's absolute default close control would overlap this header's actions. */}
      <SheetContent
        side="right"
        showCloseButton={false}
        className="flex w-full flex-col gap-0 p-0 sm:max-w-2xl"
        onInteractOutside={preventOutsideDismissWhenDirty(detailsEditing.hasUnsavedChanges)}
        onEscapeKeyDown={(event) => {
          // A held Escape that canceled an inline edit must not also close the panel.
          if (event.repeat) {
            event.preventDefault()
            return
          }
          // Radix sees Escape before the inline details form, so leave it to cancel the edit.
          // A save disables the fields, which drops focus to the page.
          if (
            state.detailsSaving ||
            (event.target instanceof Element &&
              event.target.closest('[data-gitlab-details-editor]'))
          ) {
            event.preventDefault()
          }
        }}
      >
        <VisuallyHidden.Root>
          <SheetTitle>
            {item ? visibleTitle : t('auto.components.GitLabItemDialog.3a051b8ade', 'Work item')}
          </SheetTitle>
          <SheetDescription>
            {t('auto.components.GitLabItemDialog.30c97083c2', 'GitLab work item detail')}
          </SheetDescription>
        </VisuallyHidden.Root>

        {item ? (
          <>
            <header className="flex-none border-b border-border/40 px-5 py-4">
              <div className="flex items-start gap-3">
                <Icon className="mt-0.5 size-5 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-mono">
                      {prefix}
                      {item.number}
                    </span>
                    <StateBadge state={visibleState ?? item.state} />
                    {item.author ? (
                      <span>
                        {t('auto.components.GitLabItemDialog.9bfb4a24d7', 'by')} {item.author}
                      </span>
                    ) : null}
                  </div>
                  <h2 className="mt-1.5 text-lg font-semibold leading-tight text-foreground">
                    {visibleTitle}
                  </h2>
                  {visibleLabels.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {visibleLabels.map((label) => (
                        <span
                          key={label}
                          className="rounded-full border border-border/50 bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                        >
                          {label}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('auto.components.GitLabItemDialog.b3c156dd51', 'Refresh')}
                    disabled={loading}
                    onClick={handleRefresh}
                    className="size-7"
                  >
                    {loading ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="size-3.5" />
                    )}
                  </Button>
                  <SheetClose asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7"
                      aria-label={t('auto.components.GitLabItemDialog.a199eb364b', 'Close')}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </SheetClose>
                </div>
              </div>
            </header>

            <Tabs defaultValue="description" className="flex min-h-0 flex-1 flex-col">
              <TabsList
                className="mx-5 mt-3 self-start"
                aria-label={t('auto.components.GitLabItemDialog.3a051b8ade', 'Work item')}
              >
                <TabsTrigger value="description">
                  {t('auto.components.GitLabItemDialog.908d8d2a73', 'Description')}
                </TabsTrigger>
                <TabsTrigger value="conversation">
                  {t('auto.components.GitLabItemDialog.c996e2962c', 'Conversation')}
                  {details?.comments?.length ? (
                    <span className="ml-1.5 rounded-full bg-muted px-1.5 text-[10px] font-medium">
                      {details.comments.length}
                    </span>
                  ) : null}
                </TabsTrigger>
                {isMR ? (
                  <TabsTrigger value="files">
                    {t('auto.components.GitLabItemDialog.be3d291837', 'Files')}
                    {details?.files?.length ? (
                      <span className="ml-1.5 rounded-full bg-muted px-1.5 text-[10px] font-medium">
                        {details.files.length}
                      </span>
                    ) : null}
                  </TabsTrigger>
                ) : null}
                {isMR ? (
                  <TabsTrigger value="pipeline">
                    {t('auto.components.GitLabItemDialog.02cbe2de44', 'Pipeline')}
                    {details?.pipelineJobs?.length ? (
                      <span className="ml-1.5 rounded-full bg-muted px-1.5 text-[10px] font-medium">
                        {details.pipelineJobs.length}
                      </span>
                    ) : null}
                  </TabsTrigger>
                ) : null}
              </TabsList>

              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-sleek">
                {/* Why: a failed reread keeps the loaded content; the error replaces nothing and the write owns its feedback. */}
                {error && !details ? (
                  <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive wrap-anywhere">
                    {error}
                  </div>
                ) : null}
                <GitLabDescriptionTab
                  item={item}
                  state={state}
                  detailsEditing={detailsEditing}
                  reviewActions={reviewActions}
                />
                <GitLabConversationTab item={item} state={state} reviewActions={reviewActions} />
                <GitLabFilesTab item={item} state={state} reviewActions={reviewActions} />
                <GitLabPipelineTab item={item} state={state} pipelineActions={pipelineActions} />
              </div>
            </Tabs>

            <footer className="flex-none space-y-3 border-t border-border/40 px-5 py-3">
              {field.hint}
              <div className="flex items-end gap-2">
                <ImeTextarea
                  {...field.props}
                  value={commentDraft}
                  onChange={(event) => updateCommentDraft(event.target.value)}
                  placeholder={t(
                    'auto.components.GitLabItemDialog.c08e1d5a57',
                    'Comment on {{value0}}{{value1}}…',
                    { value0: prefix, value1: item.number }
                  )}
                  rows={2}
                  disabled={commentSubmitting}
                  className="aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:border-destructive min-h-9 w-full resize-none rounded-md border border-input bg-transparent px-2.5 py-1.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50"
                  onKeyDown={(event) => {
                    // Textarea submit is local behavior rather than a configurable app command.
                    if (isScreenSubmitShortcut(event) && field.canSubmit && !commentSubmitting) {
                      event.preventDefault()
                      void primaryActions.handleSubmitComment()
                    }
                  }}
                />
                <Button
                  size="sm"
                  disabled={!field.canSubmit || commentSubmitting}
                  onClick={() => void primaryActions.handleSubmitComment()}
                  className="shrink-0 gap-1.5"
                >
                  {commentSubmitting ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <Send className="size-3.5" />
                  )}
                  {t('auto.components.GitLabItemDialog.84012fa8fb', 'Comment')}
                </Button>
              </div>

              <div className="flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={(event) => openAppHttpLink(item.url, { event })}
                  className="gap-1.5"
                >
                  <ExternalLink className="size-3.5" />
                  {t('auto.components.GitLabItemDialog.f2e64d1c20', 'Open in GitLab')}
                </Button>
                <div className="flex items-center gap-2">
                  {onCreateWorkspace ? (
                    <TaskStartSplit
                      variant="outline"
                      size="icon-sm"
                      menuLabel={t('bots.sendTask.moreWorkspaceActions', 'More workspace actions')}
                      menu={
                        hasReachableBot ? (
                          <SendToBotMenuItem
                            target={gitlabSendTarget({ ...item, title: visibleTitle }, 'detail')}
                          />
                        ) : null
                      }
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onCreateWorkspace({ ...item, title: visibleTitle })}
                      >
                        {t('auto.components.GitLabItemDialog.131865e231', 'Create workspace')}
                      </Button>
                    </TaskStartSplit>
                  ) : null}
                  {canMerge ? (
                    <Button
                      size="sm"
                      disabled={actionInFlight !== null}
                      onClick={() => void primaryActions.handleMerge()}
                    >
                      {actionInFlight === 'merge' ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : null}
                      {t('auto.components.GitLabItemDialog.16b3412570', 'Merge')}
                    </Button>
                  ) : null}
                  {canClose ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={actionInFlight !== null}
                      onClick={() => void primaryActions.handleClose()}
                    >
                      {actionInFlight === 'close' ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : null}
                      {t('auto.components.GitLabItemDialog.a199eb364b', 'Close')}
                    </Button>
                  ) : null}
                  {canReopen ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={actionInFlight !== null}
                      onClick={() => void primaryActions.handleReopen()}
                    >
                      {actionInFlight === 'reopen' ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : null}
                      {t('auto.components.GitLabItemDialog.65e784c1f1', 'Reopen')}
                    </Button>
                  ) : null}
                </div>
              </div>
            </footer>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
