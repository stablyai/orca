import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useRef } from 'react'
import { LoaderCircle, Send } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  getScreenSubmitShortcutLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { isUnassignedShortcutLabel } from '@/i18n/unassigned-label'
import type { LinearLocalComment } from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useLinearIssueCommentDraft } from './use-linear-issue-comment-draft'

export function LinearIssueCommentFooter({
  issueId,
  workspaceId,
  onCommentAdded,
  variant = 'compact',
  sourceContext
}: {
  issueId: string
  workspaceId?: string | null
  onCommentAdded: (comment: LinearLocalComment) => void
  variant?: 'compact' | 'linear-page'
  sourceContext?: TaskSourceContext | null
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const submitShortcutLabel = getScreenSubmitShortcutLabel()
  const { body, submitting, handleFooterRef, editBody, handleSubmit } = useLinearIssueCommentDraft({
    issueId,
    workspaceId,
    onCommentAdded,
    providerSettings
  })
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const autoGrow = useCallback(() => {
    const el = textareaRef.current
    if (!el) {
      return
    }
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`
  }, [])

  const field = useCommentField(body)

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isScreenSubmitShortcut(e)) {
        e.preventDefault()
        handleSubmit()
      }
    },
    [handleSubmit]
  )

  if (variant === 'linear-page') {
    return (
      <div
        ref={handleFooterRef}
        className="rounded-xl border border-border/70 bg-background shadow-xs"
      >
        <ImeTextarea
          {...field.props}
          ref={textareaRef}
          value={body}
          onChange={(e) => {
            editBody(e.target.value)
            autoGrow()
          }}
          onKeyDown={handleKeyDown}
          placeholder={t('auto.components.LinearItemDrawer.2820f0f0f0', 'Leave a comment...')}
          rows={3}
          className="aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:border-destructive scrollbar-sleek min-h-24 max-h-40 w-full resize-none overflow-y-auto rounded-t-xl bg-transparent px-5 py-4 text-sm placeholder:text-muted-foreground focus-visible:outline-none"
        />
        {field.hint && <div className="px-4 pb-2">{field.hint}</div>}
        <div className="flex items-center justify-between px-4 pb-3">
          <span className="text-[11px] text-muted-foreground">
            {!isUnassignedShortcutLabel(submitShortcutLabel)
              ? t('auto.components.LinearItemDrawer.fda549766e', '{{value0}} to comment', {
                  value0: submitShortcutLabel
                })
              : ''}
          </span>
          <Button
            size="icon-sm"
            onClick={handleSubmit}
            disabled={!field.canSubmit || submitting}
            aria-label={t('auto.components.LinearItemDrawer.d369841269', 'Send comment')}
          >
            {submitting ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Send className="size-3.5" />
            )}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div
      ref={handleFooterRef}
      className="space-y-2 border-t border-border/60 bg-background/40 px-4 py-3"
    >
      {field.hint}
      <div className="flex items-end gap-2">
        <ImeTextarea
          {...field.props}
          ref={textareaRef}
          value={body}
          onChange={(e) => {
            editBody(e.target.value)
            autoGrow()
          }}
          onKeyDown={handleKeyDown}
          placeholder={t('auto.components.LinearItemDrawer.2fcff829a8', 'Add a comment…')}
          rows={1}
          className="aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:border-destructive scrollbar-sleek min-h-[32px] max-h-[96px] flex-1 resize-none overflow-y-auto rounded-md border border-input bg-transparent px-3 py-2 text-[13px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        <Button
          size="icon"
          onClick={handleSubmit}
          disabled={!field.canSubmit || submitting}
          className="size-8 shrink-0"
          aria-label={t('auto.components.LinearItemDrawer.d369841269', 'Send comment')}
        >
          {submitting ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Send className="size-3.5" />
          )}
        </Button>
      </div>
    </div>
  )
}
