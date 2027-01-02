import React from 'react'
import { Button } from '@/components/ui/button'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitHubEmojiMarkdown } from '@/components/github/github-emoji-shortcodes'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { useProjectItemBodyEdit } from './use-project-item-text-edit'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export function ProjectItemDescription({
  body,
  bodyImageUrls,
  editable,
  edit
}: {
  body: string
  bodyImageUrls: GitHubWorkItemDetails['bodyImageUrls']
  editable: boolean
  edit: ReturnType<typeof useProjectItemBodyEdit>
}): React.JSX.Element {
  const t = useTranslate()
  return edit.editing ? (
    <div className="flex flex-col gap-2">
      <textarea
        autoFocus
        data-project-item-editor
        aria-label={t('auto.components.GitHubItemDialog.52b20b56f7', 'Description')}
        disabled={edit.saving}
        value={edit.draft}
        onChange={(e) => edit.setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !isImeOwnedKeyboardEvent(e) && !edit.saving) {
            e.preventDefault()
            edit.cancel()
          }
        }}
        className="min-h-[140px] w-full rounded border border-border/50 bg-background p-2 text-sm"
      />
      <div className="flex gap-2">
        <Button size="sm" disabled={edit.saving} onClick={() => void edit.commit()}>
          {t('auto.components.github.project.slug.dialog.SlugDialogBody.e64f6c3eff', 'Save')}
        </Button>
        <Button size="sm" variant="ghost" disabled={edit.saving} onClick={edit.cancel}>
          {t('auto.components.github.project.slug.dialog.SlugDialogBody.a91735d19f', 'Cancel')}
        </Button>
      </div>
    </div>
  ) : body ? (
    <button
      type="button"
      disabled={!editable}
      className="block w-full text-left disabled:cursor-not-allowed"
      onClick={edit.start}
    >
      <CommentMarkdown
        content={body}
        bodyImageUrls={bodyImageUrls}
        extension={gitHubEmojiMarkdown}
        variant="document"
      />
    </button>
  ) : (
    <button
      type="button"
      disabled={!editable}
      className="text-xs italic text-muted-foreground hover:underline disabled:cursor-not-allowed disabled:no-underline"
      onClick={edit.start}
    >
      {t(
        'auto.components.github.project.slug.dialog.SlugDialogBody.41169e41fb',
        'Add a description…'
      )}
    </button>
  )
}
