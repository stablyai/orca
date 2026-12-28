import { useState } from 'react'
import { LoaderCircle, Pencil, TriangleAlert } from 'lucide-react'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { documentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { gitHubEmojiMarkdown } from '@/components/github/github-emoji-shortcodes'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { DescriptionBodyLoading } from '@/components/github/DescriptionBodyLoading'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { RightPanelCommentSubmitResult } from '../comments/right-panel-comment-composer'
import type {
  SidebarDescriptionData,
  SidebarDetailState
} from '../review-data/pull-request-sidebar-detail-state'
import './pull-request-markdown.css'

// Images and links keep the document renderer's signed URLs and link handling.
const DESCRIPTION_MARKDOWN: CommentMarkdownExtension = {
  ...gitHubEmojiMarkdown,
  components: { img: documentCommentMarkdownComponents.img, a: documentCommentMarkdownComponents.a }
}

type PullRequestDescriptionSectionProps = {
  /** The exact review shown; its unsaved text waits under this key. */
  reviewKey: string
  description: SidebarDetailState<SidebarDescriptionData>
  githubRepo?: GitHubRepositoryIdentity | null
  canEdit: boolean
  /** Resolves once the shown body is the saved one. */
  onSave: (nextBody: string) => Promise<RightPanelCommentSubmitResult>
  onRetry: () => void
}

function LoadedDescription({
  reviewKey,
  data,
  empty,
  githubRepo,
  canEdit,
  onSave
}: Omit<PullRequestDescriptionSectionProps, 'description' | 'onRetry'> & {
  data: SidebarDescriptionData
  empty: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [startedEdit, setStartedEdit] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const {
    body: unsentBody,
    edited,
    setBody,
    sending: saving,
    send,
    discard
  } = useUnsentReviewText(`${reviewKey}::description`)
  const draft = edited ? unsentBody : data.body
  const editLabel = t('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')

  const closeEdit = (): void => {
    setStartedEdit(false)
    setError(null)
    discard()
  }
  const save = async (): Promise<void> => {
    if (draft === data.body) {
      closeEdit()
      return
    }
    setError(null)
    try {
      const saved = await send(async () => {
        const result = await onSave(draft)
        if (!result.ok) {
          setError(codeHostErrorText(result))
        }
        return result.ok
      })
      if (saved) {
        setStartedEdit(false)
      }
    } catch (failure) {
      setError(
        readIpcErrorDetail(failure) ??
          t('auto.components.PullRequestPage.d94810f652', 'Failed to update description.')
      )
    }
  }

  if (canEdit && (startedEdit || edited)) {
    return (
      <>
        <Textarea
          variant="reading"
          autoFocus={startedEdit}
          rows={14}
          aria-label={t('auto.components.PullRequestPage.778683ec84', 'Description')}
          value={draft}
          disabled={saving}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              closeEdit()
            } else if (isScreenSubmitShortcut(event)) {
              event.preventDefault()
              if (!event.repeat) {
                void save()
              }
            }
          }}
        />
        {error ? (
          <p role="alert" className="mt-2 flex items-start gap-2 text-[13px] leading-5">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">{error}</span>
          </p>
        ) : null}
        <div className="mt-2 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sidebar-form"
            disabled={saving}
            onClick={closeEdit}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sidebar-form" disabled={saving} onClick={() => void save()}>
            {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('common.save', 'Save')}
          </Button>
        </div>
      </>
    )
  }
  return (
    <>
      {canEdit ? (
        // Floats, so a full first line wraps beside it instead of running under it.
        <span className="float-right -mt-2 -mr-1 flex can-hover:opacity-0 group-hover/description:opacity-100 has-focus-visible:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={editLabel}
                onClick={() => setStartedEdit(true)}
              >
                <Pencil className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{editLabel}</TooltipContent>
          </Tooltip>
        </span>
      ) : null}
      {empty ? (
        <p className="text-muted-foreground">
          {t('auto.components.PullRequestPage.c8ea6c7c4c', 'No description provided.')}
        </p>
      ) : (
        <NativeChatMarkdown
          content={data.body}
          bodyImageUrls={data.bodyImageUrls}
          githubRepo={githubRepo}
          variant="document"
          chatSyntax={false}
          extension={DESCRIPTION_MARKDOWN}
          className="pull-request-markdown"
        />
      )}
    </>
  )
}

/** The Overview tab's description. The pane around it owns the 12px page edge. */
export function PullRequestDescriptionSection({
  description,
  onRetry,
  ...loaded
}: PullRequestDescriptionSectionProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      aria-label={t('auto.components.PullRequestPage.778683ec84', 'Description')}
      className="group/description max-w-[720px] pt-4 pb-6 text-sm leading-[22px] text-foreground"
    >
      {description.status === 'loading' ? (
        <div
          role="status"
          aria-label={t('pullRequestSidebar.loadingDescription', 'Loading description')}
        >
          <DescriptionBodyLoading />
        </div>
      ) : description.status === 'error' ? (
        <div className="flex flex-wrap gap-x-2 text-muted-foreground">
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                {t('pullRequestSidebar.couldNotLoadDescription', "Couldn't load description")}
              </span>
            </TooltipTrigger>
            <TooltipContent>{description.message}</TooltipContent>
          </Tooltip>
          <Button type="button" variant="link-quiet" size="inlineInherit" onClick={onRetry}>
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      ) : (
        <LoadedDescription
          key={loaded.reviewKey}
          {...loaded}
          data={description.data}
          empty={description.empty}
        />
      )}
    </section>
  )
}
