import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { linearAddIssueComment } from '@/runtime/linear/runtime-linear-issue-client'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { translate } from '@/i18n/i18n'
import type { LinearLocalComment } from './linear-item-drawer-types'

type CommentSend = { discarded: boolean }

// By issue id, kept for the session: leaving the issue unmounts the box that holds the text.
// `send` is the send this text was left over from, so clearing it later discards that comment too.
const unsentComments = new Map<string, { text: string; send?: CommentSend }>()

/** The comment being written for one issue, and sending it. */
export function useLinearIssueCommentDraft({
  issueId,
  workspaceId,
  onCommentAdded,
  sourceContext
}: {
  issueId: string
  workspaceId?: string | null
  onCommentAdded: (comment: LinearLocalComment) => void
  sourceContext?: TaskSourceContext | null
}) {
  const settings = useAppStoreKey('settings')
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const [body, setBody] = useState(() => unsentComments.get(issueId)?.text ?? '')
  const [submitting, setSubmitting] = useState(false)
  const submitInFlightRef = useRef(false)
  const sendRef = useRef(unsentComments.get(issueId)?.send)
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

  return { body, submitting, handleFooterRef, editBody, handleSubmit }
}
