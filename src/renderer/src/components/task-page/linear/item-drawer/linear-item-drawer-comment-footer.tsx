import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useRef, useState } from 'react'
import { LoaderCircle, Send } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import {
  getScreenSubmitShortcutLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { linearAddIssueComment } from '@/runtime/linear/runtime-linear-issue-client'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { isUnassignedShortcutLabel } from '@/i18n/unassigned-label'
import type { LinearLocalComment } from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'

type CommentSend = { discarded: boolean }

// By issue id, kept for the session: leaving the issue unmounts the box that holds the text.
// `send` is the send this text was left over from, so clearing it later discards that comment too.
const unsentComments = new Map<string, { text: string; send?: CommentSend }>()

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
  const [body, setBody] = useState(() => unsentComments.get(issueId)?.text ?? '')
  const [submitting, setSubmitting] = useState(false)
  const submitInFlightRef = useRef(false)
  const sendRef = useRef(unsentComments.get(issueId)?.send)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mountedRef = useRef(true)

  const handleFooterRef = useCallback((node: HTMLDivElement | null): void => {
    // Track the footer’s attached lifetime so late submissions cannot write stale local state.
    mountedRef.current = node !== null
  }, [])

  const editBody = (text: string): void => {
    setBody(text)
    unsentComments.set(issueId, { text, send: sendRef.current })
    if (text === '' && sendRef.current) {
      sendRef.current.discarded = true
    }
  }

  const autoGrow = useCallback(() => {
    const el = textareaRef.current
    if (!el) {
      return
    }
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`
  }, [])

  const handleSubmit = useCallback(async () => {
    const bodyState = getCommentBodySubmitState(body)
    if (submitInFlightRef.current || bodyState.status !== 'ready') {
      return
    }
    const send: CommentSend = { discarded: false }
    const reportFailure = (reason?: string): void => {
      // A box reopened blank never showed this comment, so blanking it is not a discard.
      if (!send.discarded && !unsentComments.get(issueId)?.text) {
        unsentComments.set(issueId, { text: body })
      }
      const failed = translate(
        'auto.components.LinearItemDrawer.6ab35eafd5',
        'Failed to add comment'
      )
      if (mountedRef.current) {
        toast.error(reason ?? failed)
      } else {
        toast.error(failed, { description: reason })
      }
    }
    submitInFlightRef.current = true
    sendRef.current = send
    setSubmitting(true)
    // Reopening the issue during the send must not offer the same comment for a second one.
    unsentComments.delete(issueId)
    try {
      const result = await linearAddIssueComment(
        providerSettings,
        issueId,
        bodyState.body,
        workspaceId
      )
      const typed = result as { ok: boolean; id?: string; error?: string }
      if (!typed.ok) {
        reportFailure(typed.error)
        return
      }
      // An edit undone during the send put the posted text back.
      if (unsentComments.get(issueId)?.text === body) {
        unsentComments.delete(issueId)
      }
      if (mountedRef.current) {
        setBody((current) => (current === body ? '' : current))
        useAppStore.getState().recordFeatureInteraction('linear-tasks')
        onCommentAdded({
          id: typed.id ?? createBrowserUuid(),
          body: bodyState.body,
          createdAt: new Date().toISOString()
        })
      }
    } catch (err) {
      reportFailure(err instanceof Error ? taskProviderErrorText(err.message) : undefined)
    } finally {
      submitInFlightRef.current = false
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }, [body, issueId, onCommentAdded, providerSettings, workspaceId])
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
