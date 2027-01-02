import React from 'react'
import { GitHubImageTextarea } from '@/components/github/GitHubImageTextarea'
import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { CommentEdit } from './use-comment-edit'

export function CommentEditForm({
  edit,
  imageUploadAddress,
  className
}: {
  edit: CommentEdit
  imageUploadAddress?: GitHubImageIntake['address']
  className: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className={cn('mt-1 flex flex-col gap-1.5', className)}>
      <GitHubImageTextarea
        imageUpload={
          imageUploadAddress
            ? { address: imageUploadAddress, onPending: edit.onImagesPending }
            : undefined
        }
        autoFocus={edit.startedHere}
        aria-label={t(
          'auto.components.github.project.slug.dialog.Comments.editCommentLabel',
          'Edit comment'
        )}
        value={edit.draft}
        onValueChange={edit.setDraft}
        onClick={(event) => event.stopPropagation()}
        className="min-h-[60px] w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-[11px] leading-snug text-foreground"
      />
      <div className="flex justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={edit.sending}
          onClick={(event) => {
            event.stopPropagation()
            edit.cancel()
          }}
        >
          {t('auto.components.right.sidebar.checks.panel.content.b062f55f29', 'Cancel')}
        </Button>
        <Button
          type="button"
          size="xs"
          disabled={!edit.canSave}
          onClick={(event) => {
            event.stopPropagation()
            void edit.save()
          }}
        >
          {t('auto.components.right.sidebar.checks.panel.content.f6a40263ff', 'Save')}
        </Button>
      </div>
    </div>
  )
}
