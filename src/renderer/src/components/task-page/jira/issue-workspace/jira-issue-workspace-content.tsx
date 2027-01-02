import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { useId } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ArrowRight, LoaderCircle, RefreshCw, Save, Send } from 'lucide-react'
import { JiraReadFailureLine } from '../jira-read-failure-line'
import { JiraIssueMarkdown } from './jira-issue-markdown'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { SendToBotMenuItem, TaskStartSplit } from '@/components/bots/send-to-bot/TaskStartSplit'
import { jiraSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { RelativeTimeLabel } from '@/components/relative-time-label'
import type { JiraComment, JiraIssue } from '#shared/jira/jira-types'

export type JiraIssueWorkspaceAction = {
  label: string
  icon: LucideIcon
  action: () => void
}

export function JiraIssueWorkspaceContent({
  displayed,
  imageTarget,
  titleDraft,
  setTitleDraft,
  titleSaving,
  labelsDraft,
  setLabelsDraft,
  handleSaveTitle,
  handleSaveLabels,
  pendingFields,
  loadFailure = null,
  comments,
  commentsError,
  commentsLoading,
  retryComments,
  onUse,
  hasReachableBot,
  actionItems
}: {
  displayed: JiraIssue
  imageTarget: RuntimeClientTarget
  titleDraft: string
  setTitleDraft: (value: string) => void
  titleSaving: boolean
  labelsDraft: string
  setLabelsDraft: (value: string) => void
  handleSaveTitle: () => void
  handleSaveLabels: () => void
  pendingFields: ReadonlySet<string>
  /** Set when the description has no text because it could not be read. */
  loadFailure?: JiraIssueLoadFailure | null
  comments: JiraComment[]
  commentsError: string | null
  commentsLoading: boolean
  retryComments: () => void
  onUse: (issue: JiraIssue) => void
  hasReachableBot: boolean
  actionItems: JiraIssueWorkspaceAction[]
}): React.JSX.Element {
  const t = useTranslate()
  const saveLabel = t('auto.components.LinearItemDrawer.b5675b0694', 'Save')
  const titleFieldId = useId()
  const labelsFieldId = useId()
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-[minmax(0,1fr)_228px]">
      <div className="min-h-0 overflow-y-auto scrollbar-sleek">
        <section className="border-b border-border/40 px-4 py-4">
          <div className="grid gap-2">
            <label htmlFor={titleFieldId} className="text-[11px] font-medium text-muted-foreground">
              {t('auto.components.JiraIssueWorkspace.444865b4a8', 'Title')}
            </label>
            <div className="flex gap-2">
              <Input
                id={titleFieldId}
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    handleSaveTitle()
                  }
                }}
                className="h-8 text-xs"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleSaveTitle}
                    disabled={titleSaving}
                    aria-label={saveLabel}
                  >
                    {titleSaving ? (
                      <LoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <Save className="size-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {saveLabel}
                </TooltipContent>
              </Tooltip>
            </div>
            <label
              htmlFor={labelsFieldId}
              className="mt-2 text-[11px] font-medium text-muted-foreground"
            >
              {t('auto.components.JiraIssueWorkspace.aee97b6913', 'Labels')}
            </label>
            <div className="flex gap-2">
              <Input
                id={labelsFieldId}
                value={labelsDraft}
                onChange={(event) => setLabelsDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    if (!pendingFields.has('labels')) {
                      handleSaveLabels()
                    }
                  }
                }}
                placeholder={t('auto.components.JiraIssueWorkspace.0f3c07a901', 'backend, bug')}
                className="h-8 text-xs"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleSaveLabels}
                    disabled={pendingFields.has('labels')}
                    aria-label={saveLabel}
                  >
                    {pendingFields.has('labels') ? (
                      <LoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <Save className="size-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {saveLabel}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        </section>

        <section className="border-b border-border/40 px-4 py-4">
          <div className="mb-2 flex items-center gap-2">
            <JiraIcon className="size-3 text-muted-foreground" />
            <span className="text-xs font-medium text-foreground">{displayed.issueType.name}</span>
            <span className="text-xs text-muted-foreground">
              {displayed.project.key} ·{' '}
              {displayed.assignee?.displayName ??
                t('auto.components.JiraIssueWorkspace.0b6b5646ed', 'Unassigned')}
            </span>
          </div>
          {loadFailure ? (
            <JiraIssueLoadFailureLine {...loadFailure} />
          ) : displayed.description?.trim() ? (
            <JiraIssueMarkdown
              target={imageTarget}
              content={displayed.description}
              className="text-[14px] leading-relaxed"
            />
          ) : (
            <p className="text-sm italic text-muted-foreground">
              {t('auto.components.JiraIssueWorkspace.c4889a47e4', 'No description provided.')}
            </p>
          )}
        </section>

        <section className={cn('px-4 py-4', loadFailure?.withComments && 'hidden')}>
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-foreground">
                {t('auto.components.JiraIssueWorkspace.9a980b06b9', 'Comments')}
              </span>
              {comments.length > 0 ? (
                <span className="text-[12px] text-muted-foreground">{comments.length}</span>
              ) : null}
            </div>
            {commentsError ? (
              <Button
                variant="outline"
                size="xs"
                onClick={retryComments}
                disabled={commentsLoading}
                className="gap-1"
              >
                {commentsLoading ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                {t('auto.components.JiraIssueWorkspace.5cd09beaf9', 'Retry')}
              </Button>
            ) : null}
          </div>
          {commentsError ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive wrap-anywhere">
              {commentsError}
            </div>
          ) : commentsLoading && comments.length === 0 ? (
            <div className="flex items-center justify-center py-8">
              <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
            </div>
          ) : comments.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('auto.components.JiraIssueWorkspace.9178090e26', 'No comments yet.')}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {comments.map((comment) => (
                <div key={comment.id} className="rounded-md border border-border/50 bg-muted/20">
                  <div className="flex min-w-0 items-center gap-2 border-b border-border/40 px-3 py-2">
                    {comment.user?.avatarUrl ? (
                      <img
                        src={comment.user.avatarUrl}
                        alt=""
                        className="size-5 shrink-0 rounded-full"
                      />
                    ) : null}
                    <span className="truncate text-[13px] font-semibold text-foreground">
                      {comment.user?.displayName ??
                        t('auto.components.JiraIssueWorkspace.666cfdd835', 'Unknown')}
                    </span>
                    <span className="shrink-0 text-[12px] text-muted-foreground">
                      <RelativeTimeLabel at={comment.createdAt} />
                    </span>
                  </div>
                  <div className="px-3 py-2">
                    <JiraIssueMarkdown
                      target={imageTarget}
                      content={comment.body}
                      compact
                      className="text-[13px] leading-relaxed"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <aside className="border-t border-border/50 bg-muted/20 px-3 py-3 xl:border-l xl:border-t-0">
        <TaskStartSplit
          size="icon"
          chevronClassName="size-4"
          groupClassName="mb-3 w-full sm:hidden"
          menuLabel={t('bots.sendTask.moreWorkspaceActions', 'More workspace actions')}
          menu={
            hasReachableBot ? (
              <SendToBotMenuItem target={jiraSendTarget(displayed, 'detail')} />
            ) : null
          }
        >
          <Button
            onClick={() => onUse(displayed)}
            className={cn('mb-3 w-full justify-center sm:hidden', hasReachableBot && 'mb-0 flex-1')}
          >
            {t('auto.components.JiraIssueWorkspace.2441be6f9f', 'Start workspace')}
            <ArrowRight className="size-4" />
          </Button>
        </TaskStartSplit>
        <div className="grid gap-1">
          {actionItems.map((item) => {
            const Icon = item.icon
            return (
              <Tooltip key={item.label}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={item.action}
                    className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition hover:bg-accent hover:text-accent-foreground"
                  >
                    <Icon className="size-3.5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left" sideOffset={6}>
                  {item.label}
                </TooltipContent>
              </Tooltip>
            )
          })}
        </div>
      </aside>
    </div>
  )
}

type JiraIssueLoadFailure = {
  reason: string
  /** The comments failed too; this line then speaks for both. */
  withComments: boolean
  retrying: boolean
  retry: () => void
}

function JiraIssueLoadFailureLine({
  reason,
  withComments,
  retrying,
  retry
}: JiraIssueLoadFailure): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status">
      <JiraReadFailureLine
        className="text-sm"
        sentence={
          <p className="min-w-0 truncate">
            {withComments
              ? t(
                  'jira.failedRead.descriptionAndComments',
                  "Couldn't load the description or comments."
                )
              : t('jira.failedRead.description', "Couldn't load the description.")}
          </p>
        }
        reasons={[reason]}
        action={
          <Button
            variant="outline"
            size="xs"
            onClick={retry}
            disabled={retrying}
            className="-my-0.5 gap-1"
          >
            {retrying ? (
              <LoaderCircle className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('auto.components.JiraIssueWorkspace.5cd09beaf9', 'Retry')}
          </Button>
        }
      />
    </div>
  )
}

export function JiraIssueCommentComposer({
  commentDraft,
  setCommentDraft,
  commentSubmitting,
  handleSubmitComment
}: {
  commentDraft: string
  setCommentDraft: (value: string) => void
  commentSubmitting: boolean
  handleSubmitComment: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const field = useCommentField(commentDraft)
  const commentPlaceholder = t(
    'auto.components.JiraIssueWorkspace.a585fd204e',
    'Add a Jira comment...'
  )
  return (
    <div className="flex-none border-t border-border/50 bg-background px-3 py-3">
      {field.hint}
      <div className="flex gap-2">
        <textarea
          {...field.props}
          value={commentDraft}
          onChange={(event) => setCommentDraft(event.target.value)}
          aria-label={commentPlaceholder}
          placeholder={commentPlaceholder}
          rows={2}
          disabled={commentSubmitting}
          className="aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:border-destructive min-h-10 flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button
          onClick={handleSubmitComment}
          disabled={!field.canSubmit || commentSubmitting}
          className="self-end gap-2"
        >
          {commentSubmitting ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <Send className="size-4" />
          )}
          {t('auto.components.JiraIssueWorkspace.b0b92666c9', 'Comment')}
        </Button>
      </div>
    </div>
  )
}
