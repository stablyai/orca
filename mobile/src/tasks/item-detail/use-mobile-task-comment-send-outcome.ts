import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { taskItemIdentity } from './github-task-identity'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailComment, DetailPayload } from '../mobile-tasks-provider-detail-types'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'

// Which draft a send came from: the item's comment box, or a reply box keyed by comment id.
export type CommentDraftSlot = 'comment' | `reply:${string}`

type CommentSend = { item: string; priorIds: ReadonlySet<string>; startedAt: number }

// A long thread's refresh can show older comments the send never saw; allow for the phone's clock running ahead.
const SEND_CLOCK_SKEW_MS = 5 * 60_000

type CommentSendOutcome = {
  item: string
  slot: CommentDraftSlot
  notice: string
  // Only an unconfirmed send can still turn out posted; a later thread read settles it.
  unconfirmed: { send: CommentSend; postedBody: string; clearDraft: () => void } | null
}

function itemIdentity(item: ActionableTaskItem | null): string | null {
  return item && taskItemIdentity(item)
}

// Hosted review details mix regular conversation posts with inline notes and review summaries.
function isConversationComment(
  comment: DetailComment,
  type: 'pr' | 'mr' | 'issue' | undefined
): boolean {
  if (type === 'mr') {
    // GitLab also gives ordinary notes thread IDs. Only resolvable discussions have a resolution state.
    return !comment.path && comment.isResolved === undefined
  }
  if (type === 'pr') {
    return (
      !comment.threadId &&
      !comment.path &&
      !/#(?:discussion_r|pullrequestreview-)/.test(comment.url ?? '')
    )
  }
  return true
}

export function sameCommentText(a: string, b: string): boolean {
  return a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim()
}

// A lost reply or a connection handover cannot prove the host did not post; only a refusal can.
export function isCommentSendUnconfirmed(error: unknown): boolean {
  return isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
}

export function useMobileTaskCommentSendOutcome(model: {
  actionItem: ActionableTaskItem | null
  detailPayload: DetailPayload | null
  requestDetailRefresh: () => void
}) {
  const { actionItem, detailPayload, requestDetailRefresh } = model
  const [outcome, setOutcome] = useState<CommentSendOutcome | null>(null)
  const openItem = itemIdentity(actionItem)
  const conversationType =
    outcome?.slot === 'comment' &&
    (actionItem?.provider === 'github' || actionItem?.provider === 'gitlab')
      ? actionItem.source.type
      : undefined

  // Read only by a send, which starts after the commit that showed the thread.
  const threadRef = useRef(detailPayload)
  useLayoutEffect(() => {
    threadRef.current = detailPayload
  }, [detailPayload])
  const openItemRef = useRef(openItem)
  useLayoutEffect(() => {
    openItemRef.current = openItem
  }, [openItem])

  useEffect(() => {
    const unconfirmed = outcome?.unconfirmed
    if (!unconfirmed || openItem !== outcome.item || !detailPayload) {
      return
    }
    // Matching text alone could be someone else's identical comment; without proof of authorship the draft stays.
    const landed = detailPayload.comments.some(
      (comment) =>
        comment.viewerDidAuthor === true &&
        !unconfirmed.send.priorIds.has(String(comment.id)) &&
        isConversationComment(comment, conversationType) &&
        Date.parse(comment.createdAt ?? '') >= unconfirmed.send.startedAt - SEND_CLOCK_SKEW_MS &&
        sameCommentText(comment.body, unconfirmed.postedBody)
    )
    if (landed) {
      unconfirmed.clearDraft()
      setOutcome(null)
    }
  }, [conversationType, detailPayload, openItem, outcome])

  const beginCommentSend = useCallback((item: ActionableTaskItem): CommentSend => {
    setOutcome(null)
    return {
      item: itemIdentity(item) ?? '',
      priorIds: new Set(threadRef.current?.comments.map((comment) => String(comment.id))),
      startedAt: Date.now()
    }
  }, [])

  // The reconnect reload may come from gh's read cache; ask for a fresh thread so a posted comment shows.
  const holdUnconfirmedCommentSend = useCallback(
    (send: CommentSend, slot: CommentDraftSlot, postedBody: string, clearDraft: () => void) => {
      setOutcome({
        item: send.item,
        slot,
        notice: translate(
          'tasks.commentSend.unconfirmed',
          'Not confirmed. Check the thread before sending again.'
        ),
        unconfirmed: { send, postedBody, clearDraft }
      })
      requestDetailRefresh()
    },
    [requestDetailRefresh]
  )

  // Reopening the item read its thread before this send landed; read it again so the comment shows.
  const refreshIfReopened = useCallback(
    (send: CommentSend) => {
      if (openItemRef.current === send.item) {
        requestDetailRefresh()
      }
    },
    [requestDetailRefresh]
  )

  const noteCommentNotSent = useCallback(
    (send: CommentSend, slot: CommentDraftSlot) =>
      setOutcome({
        item: send.item,
        slot,
        notice: translate('tasks.commentSend.failed', 'Not sent. Try sending it again.'),
        unconfirmed: null
      }),
    []
  )

  return {
    commentSendNotice:
      outcome && outcome.item === openItem ? { slot: outcome.slot, text: outcome.notice } : null,
    beginCommentSend,
    holdUnconfirmedCommentSend,
    refreshIfReopened,
    noteCommentNotSent
  }
}
