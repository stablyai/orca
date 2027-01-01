import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { taskItemIdentity } from './github-task-identity'
import { settleOwnComment } from './kept-task-detail'
import type { GitlabGithubStatusActionsModel } from './use-mobile-tasks-gitlab-github-status-actions'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'

type CommentSend = { item: string; priorIds: ReadonlySet<string>; startedAt: number }

// A long thread's refresh can show older comments the send never saw; allow for the phone's clock running ahead.
const SEND_CLOCK_SKEW_MS = 5 * 60_000

type CommentSendOutcome = {
  item: string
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
function isCommentSendUnconfirmed(error: unknown): boolean {
  return isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
}

// While a comment is on its way its draft is still saved, with what is typed meanwhile under it.
const draftWhilePosting = (body: string, typed: string) => (typed ? `${body}\n\n${typed}` : body)

function typedAfter(body: string, draft: string): string {
  return draft.startsWith(`${body}\n\n`) ? draft.slice(body.length + 2) : ''
}

type CommentSendModel = Pick<
  GitlabGithubStatusActionsModel,
  | 'actionItem'
  | 'claimPublication'
  | 'clearErrors'
  | 'detailPayload'
  | 'itemCommentDraft'
  | 'requestDetailRefresh'
  | 'setError'
  | 'setItemCommentDraft'
  | 'setItemDetail'
  | 'tryBeginMutation'
>

/** Sends the open item's comment. It shows in the discussion at once; one that fails goes back in the box. */
export function useMobileTaskCommentSend(model: CommentSendModel) {
  const {
    actionItem,
    claimPublication,
    clearErrors,
    detailPayload,
    itemCommentDraft,
    requestDetailRefresh,
    setError,
    setItemCommentDraft,
    setItemDetail,
    tryBeginMutation
  } = model
  const [posting, setPosting] = useState<{ item: string; body: string } | null>(null)
  const [outcome, setOutcome] = useState<CommentSendOutcome | null>(null)
  const openItem = itemIdentity(actionItem)
  const conversationType =
    outcome !== null && (actionItem?.provider === 'github' || actionItem?.provider === 'gitlab')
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

  // The reconnect reload may come from gh's read cache; ask for a fresh thread so a posted comment shows.
  const holdUnconfirmed = useCallback(
    (send: CommentSend, postedBody: string, clearDraft: () => void) => {
      setOutcome({
        item: send.item,
        notice: translate(
          'tasks.commentSend.unconfirmed',
          'Not confirmed. Check the thread before sending again.'
        ),
        unconfirmed: { send, postedBody, clearDraft }
      })
      // Not while another item is open: it would reload. With none open, the next one opened is read fresh.
      if (openItemRef.current === null || openItemRef.current === send.item) {
        requestDetailRefresh()
      }
    },
    [requestDetailRefresh]
  )

  const sendComment = useCallback(
    async (
      item: ActionableTaskItem,
      write: (body: string) => Promise<Partial<DetailComment> | undefined>
    ): Promise<void> => {
      const body = itemCommentDraft.trim()
      const finish = body ? tryBeginMutation() : null
      if (!finish) {
        return
      }
      clearErrors(item)
      setOutcome(null)
      const send: CommentSend = {
        item: taskItemIdentity(item),
        priorIds: new Set(threadRef.current?.comments.map((comment) => String(comment.id))),
        startedAt: Date.now()
      }
      const isCurrent = claimPublication(item)
      const clearDraft = () =>
        setItemCommentDraft((current) =>
          current.trim() === body ? '' : typedAfter(body, current) || current
        )
      const own: DetailComment = {
        id: `local-${send.startedAt}`,
        body,
        createdAt: new Date(send.startedAt).toISOString(),
        author: translate('bots.items.activity.you', 'You')
      }
      setPosting({ item: send.item, body })
      setItemDetail(
        item,
        (kept) => kept && { ...kept, comments: [...kept.comments, { ...own, sending: true }] }
      )
      try {
        const reply = await write(body)
        const saved = { ...own, ...reply, savedAt: Date.now() }
        clearDraft()
        setItemDetail(item, (kept) => settleOwnComment(kept, String(own.id), saved))
        // Without its id, only a fresh read can tell it from a copy already listed.
        if (reply?.id === undefined && openItemRef.current === send.item) {
          requestDetailRefresh()
        }
      } catch (err) {
        setItemDetail(item, (kept) => settleOwnComment(kept, String(own.id)))
        if (isCommentSendUnconfirmed(err)) {
          holdUnconfirmed(send, body, clearDraft)
        } else if (!isCurrent()) {
          setOutcome({
            item: send.item,
            notice: translate('tasks.commentSend.failed', 'Not sent. Try sending it again.'),
            unconfirmed: null
          })
        }
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.addCommentFailed', 'Failed to add comment'),
          item
        )
      } finally {
        setPosting(null)
        finish()
      }
    },
    [
      claimPublication,
      clearErrors,
      holdUnconfirmed,
      itemCommentDraft,
      requestDetailRefresh,
      setError,
      setItemCommentDraft,
      setItemDetail,
      tryBeginMutation
    ]
  )

  const postingBody = posting?.item === openItem ? posting?.body : undefined
  return {
    commentSendNotice: outcome && outcome.item === openItem ? outcome.notice : null,
    itemCommentText:
      postingBody === undefined ? itemCommentDraft : typedAfter(postingBody, itemCommentDraft),
    setItemCommentText: (text: string) =>
      setItemCommentDraft(postingBody === undefined ? text : draftWhilePosting(postingBody, text)),
    sendComment
  }
}
