import { useGitHubImagePending } from '@/components/github/use-github-image-uploads'
import type { GitHubImageUploadAddress } from '@/components/github/github-image-upload'
import React from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { MentionOption } from '../page-types'
import { MentionTextarea } from '../mentions/textarea'
import { DescriptionBodyLoading } from './conversation-loading'

export function ConversationDescription({
  imageUploadAddress,
  authorLabel,
  updatedAt,
  canEditBody,
  loading,
  detailsLoaded,
  bodyEditing,
  bodySaving,
  bodyChanged,
  body,
  bodyImageUrls,
  resolvedBodyDraft,
  bodyTextareaRef,
  mentionOptions,
  markdownGitHubRepo,
  variant = 'card',
  onCancelEdit,
  onStartEdit,
  onSave,
  onDraftChange
}: {
  imageUploadAddress?: GitHubImageUploadAddress | (() => GitHubImageUploadAddress)
  authorLabel?: string
  updatedAt?: string
  canEditBody: boolean
  loading: boolean
  detailsLoaded: boolean
  bodyEditing: boolean
  bodySaving: boolean
  bodyChanged: boolean
  body: string
  bodyImageUrls?: Record<string, string>
  resolvedBodyDraft: string
  bodyTextareaRef: React.RefObject<HTMLTextAreaElement | null>
  mentionOptions: MentionOption[]
  markdownGitHubRepo: { owner: string; repo: string; host?: string } | null
  variant?: 'card' | 'plain'
  onCancelEdit: () => void
  onStartEdit: () => void
  onSave: () => void
  onDraftChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const images = useGitHubImagePending()
  const save = () => {
    if (!images.pendingRef.current) {
      onSave()
    }
  }
  const isPlain = variant === 'plain'
  return (
    <div
      className={
        isPlain
          ? 'group/desc relative mb-6'
          : 'rounded-lg border border-border/50 bg-card shadow-xs'
      }
    >
      <div
        className={
          isPlain
            ? bodyEditing
              ? 'mb-2 flex items-center justify-end gap-1'
              : 'absolute right-0 top-0 z-10 can-hover:opacity-0 group-hover/desc:opacity-100 focus-within:opacity-100'
            : 'flex items-center gap-2 border-b border-border/50 px-3 py-2 text-[12px] text-muted-foreground'
        }
      >
        {!isPlain ? (
          <>
            <span className="font-medium text-foreground">{authorLabel}</span>
            {updatedAt ? (
              <span>
                {t('auto.components.PullRequestPage.updatedRelativeTime', 'updated {{time}}', {
                  time: formatRelativeTime(updatedAt, intlLocale)
                })}
              </span>
            ) : null}
          </>
        ) : null}
        {canEditBody && !loading && detailsLoaded ? (
          bodyEditing ? (
            <div className="ml-auto flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="gap-1.5"
                disabled={bodySaving}
                onClick={onCancelEdit}
              >
                <X className="size-3.5" />
                {t('auto.components.PullRequestPage.6591b1fa82', 'Cancel')}
              </Button>
              <Button
                type="button"
                size="xs"
                className="gap-1.5"
                disabled={bodySaving || !bodyChanged || images.pending}
                onClick={save}
              >
                {bodySaving ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Check className="size-3.5" />
                )}
                {t('auto.components.PullRequestPage.4a337ac05f', 'Save')}
              </Button>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="ml-auto size-7"
                  onClick={onStartEdit}
                  aria-label={t('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')}
                >
                  <Pencil className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {t('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')}
              </TooltipContent>
            </Tooltip>
          )
        ) : canEditBody && loading && !detailsLoaded ? (
          // Why: holds the edit button's slot so the header does not reflow when the details land.
          <span aria-hidden="true" className="ml-auto size-7 shrink-0" />
        ) : null}
      </div>
      <div
        className={
          isPlain
            ? 'text-[14.5px] leading-[1.65] text-foreground'
            : 'px-4 py-4 text-[14px] leading-relaxed text-foreground'
        }
      >
        {loading && !detailsLoaded ? (
          <DescriptionBodyLoading />
        ) : bodyEditing ? (
          <MentionTextarea
            imageUpload={{
              address: imageUploadAddress,
              onPending: images.onPending,
              enabled: !bodySaving
            }}
            textareaRef={bodyTextareaRef}
            value={resolvedBodyDraft}
            onValueChange={onDraftChange}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !bodySaving) {
                event.preventDefault()
                onCancelEdit()
                return
              }
              if (isScreenSubmitShortcut(event) && !bodySaving && bodyChanged) {
                event.preventDefault()
                save()
              }
            }}
            placeholder={t('auto.components.PullRequestPage.778683ec84', 'Description')}
            rows={12}
            mentionOptions={mentionOptions}
            wrapperClassName="flex min-h-64 w-full items-stretch"
            className="scrollbar-sleek block min-h-64 w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-[13px] leading-5 placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        ) : !detailsLoaded ? (
          // Why: no read is running or owed (e.g. no repo route), so nothing confirms the description is empty.
          <span className="text-muted-foreground">
            {t(
              'auto.components.sidebar.worktreeCardPrDisplay.prDetailsUnavailable',
              'PR details unavailable'
            )}
          </span>
        ) : body.trim() ? (
          <CommentMarkdown
            content={body}
            bodyImageUrls={bodyImageUrls}
            variant="document"
            githubRepo={markdownGitHubRepo}
            className={
              isPlain
                ? 'min-w-0 max-w-full overflow-hidden break-words text-[14.5px] leading-[1.65] [&_a]:break-all [&_code]:break-words [&_h1]:text-[19px] [&_h2]:text-[19px] [&_h3]:text-[16px] [&_pre]:max-w-full'
                : 'min-w-0 max-w-full overflow-hidden break-words text-[14px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full'
            }
          />
        ) : (
          <span className="italic text-muted-foreground">
            {t('auto.components.PullRequestPage.c8ea6c7c4c', 'No description provided.')}
          </span>
        )}
      </div>
    </div>
  )
}
