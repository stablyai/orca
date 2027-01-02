import { useRef, useState } from 'react'
import { LoaderCircle, Pencil, TriangleAlert } from 'lucide-react'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { documentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { gitHubEmojiMarkdown } from '@/components/github/github-emoji-shortcodes'
import { useGitHubDescriptionEdit } from '@/components/github/use-github-description-edit'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { DescriptionBodyLoading } from '@/components/github/DescriptionBodyLoading'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubDescriptionEdit } from '#shared/work-items/issue-mutation-types'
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
  /** Resolves once the shown body is the saved one; rejects with the reason to show. */
  onSave: (nextBody: string, edit: GitHubDescriptionEdit) => Promise<void>
  onRetry: () => void
}

function DescriptionEditor({
  edit,
  onSave
}: {
  edit: ReturnType<typeof useGitHubDescriptionEdit>
  onSave: PullRequestDescriptionSectionProps['onSave']
}): React.JSX.Element {
  const t = useTranslate()
  const [error, setError] = useState<string | null>(null)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const save = async (): Promise<void> => {
    setError(null)
    // The pressed button is about to be disabled, which would drop the focus.
    fieldRef.current?.focus({ preventScroll: true })
    try {
      await edit.save(onSave)
    } catch (failure) {
      setError(
        readIpcErrorDetail(failure) ??
          t('auto.components.PullRequestPage.d94810f652', 'Failed to update description.')
      )
    }
  }
  return (
    <>
      <Textarea
        ref={fieldRef}
        variant="reading"
        autoFocus={edit.startedHere}
        rows={14}
        aria-label={t('auto.components.PullRequestPage.778683ec84', 'Description')}
        value={edit.draft}
        // Chromium drops the focus of a disabled field, so a running save only locks it.
        readOnly={edit.saving}
        aria-busy={edit.saving}
        onChange={(event) => edit.setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (!edit.saving) {
              edit.close()
            }
          } else if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            if (!event.repeat && !edit.saving) {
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
          disabled={edit.saving}
          onClick={edit.close}
        >
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          size="sidebar-form"
          disabled={edit.saving}
          onClick={() => void save()}
        >
          <span className="relative inline-grid place-items-center">
            <span className={edit.saving ? 'opacity-0' : undefined}>
              {t('common.save', 'Save')}
            </span>
            {edit.saving ? (
              <LoaderCircle
                aria-hidden="true"
                className="absolute size-3.5 animate-spin motion-reduce:animate-none"
              />
            ) : null}
          </span>
        </Button>
      </div>
    </>
  )
}

function DescriptionBody({
  description,
  githubRepo,
  onRetry
}: Pick<
  PullRequestDescriptionSectionProps,
  'description' | 'githubRepo' | 'onRetry'
>): React.JSX.Element {
  const t = useTranslate()
  if (description.status === 'loading') {
    return (
      <div
        role="status"
        aria-label={t('pullRequestSidebar.loadingDescription', 'Loading description')}
      >
        <DescriptionBodyLoading />
      </div>
    )
  }
  if (description.status === 'error') {
    return (
      <div
        role="alert"
        className="flex flex-wrap gap-x-2 text-[13px] leading-5 text-muted-foreground"
      >
        <span>{t('pullRequestSidebar.couldNotLoadDescription', "Couldn't load description")}</span>
        <Button type="button" variant="link-quiet" size="inlineInherit" onClick={onRetry}>
          {t('common.retry', 'Retry')}
        </Button>
        <p className="w-full text-xs wrap-anywhere">{description.message}</p>
      </div>
    )
  }
  if (description.empty) {
    return (
      <p className="text-[13px] leading-5 text-muted-foreground">
        {t('auto.components.PullRequestPage.c8ea6c7c4c', 'No description provided.')}
      </p>
    )
  }
  return (
    <NativeChatMarkdown
      content={description.data.body}
      bodyImageUrls={description.data.bodyImageUrls}
      githubRepo={githubRepo}
      variant="document"
      chatSyntax={false}
      extension={DESCRIPTION_MARKDOWN}
      className="pull-request-markdown"
    />
  )
}

function LoadedDescription({
  reviewKey,
  body,
  canEdit,
  onSave,
  ...shown
}: PullRequestDescriptionSectionProps & { body: string }): React.JSX.Element {
  const t = useTranslate()
  const edit = useGitHubDescriptionEdit(body, reviewKey)
  const editLabel = t('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')
  // Losing the permission never closes an editor opened here; saving then says why it is refused.
  if (edit.startedHere || (canEdit && edit.editing)) {
    return <DescriptionEditor edit={edit} onSave={onSave} />
  }
  return (
    <>
      {canEdit && shown.description.status === 'loaded' ? (
        // Lies over the first line on hover; without hover it always shows, so it takes its own row.
        <span className="-mt-2 -mr-1 flex justify-end can-hover:absolute can-hover:top-2 can-hover:-right-1 can-hover:z-10 can-hover:m-0 can-hover:rounded-md can-hover:bg-sidebar can-hover:opacity-0 group-hover/description:opacity-100 has-focus-visible:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={editLabel}
                onClick={edit.start}
              >
                <Pencil className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{editLabel}</TooltipContent>
          </Tooltip>
        </span>
      ) : null}
      <DescriptionBody {...shown} />
    </>
  )
}

function ReviewDescription(props: PullRequestDescriptionSectionProps): React.JSX.Element {
  const { description } = props
  const loadedBody = description.status === 'loaded' ? description.data.body : null
  const [body, setBody] = useState(loadedBody)
  // A hidden panel reads as loading, and a failed read as an error: an open editor stays through both.
  if (loadedBody !== null && loadedBody !== body) {
    setBody(loadedBody)
  }
  return body === null ? (
    <DescriptionBody {...props} />
  ) : (
    <LoadedDescription {...props} body={body} />
  )
}

/** The Overview tab's description. The pane around it owns the 12px page edge. */
export function PullRequestDescriptionSection(
  props: PullRequestDescriptionSectionProps
): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      aria-label={t('auto.components.PullRequestPage.778683ec84', 'Description')}
      className="group/description relative max-w-[720px] pt-4 pb-6 text-sm leading-[22px] text-foreground"
    >
      <ReviewDescription key={props.reviewKey} {...props} />
    </section>
  )
}
