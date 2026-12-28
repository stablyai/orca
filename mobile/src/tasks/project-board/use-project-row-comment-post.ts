import { useCallback, useLayoutEffect, useRef, type SetStateAction } from 'react'
import { withTimeout } from '../../../../src/shared/concurrency/promise-timeout-fallback'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import {
  readRememberedWrite,
  isWriteUnconfirmed,
  sendRememberedWrite
} from '../../transport/rpc/remembered-write'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import {
  flushProjectRowCommentDraft,
  useProjectRowCommentDraft
} from '../item-detail/task-draft-rows'
import { sameCommentText } from '../item-detail/use-mobile-task-comment-send-outcome'
import { splitRepositorySlug } from '../item-detail/mobile-tasks-item-mapping'
import { githubProjectCommentWrite } from './mobile-task-project-board-operations'
import type { ProjectMetadataLoadingModel } from './use-mobile-tasks-project-metadata-loading'

const method = githubProjectCommentWrite.operation.method
const lookupOptions = { timeoutMs: 5_000 }
// Once the stored answer itself is unreadable, keep the warning without asking forever.
const NO_RECEIPT = 'unconfirmed'

// An open request outlives the Tasks component. Its id stays with the draft across page restarts.
const activePosts = new Set<string>()

export function useProjectRowCommentPost(model: ProjectMetadataLoadingModel) {
  const t = useMobileTranslation()
  const unconfirmedPostNotice = t(
    'tasks.commentSend.unconfirmed',
    'Not confirmed. Check the thread before sending again.'
  )
  const {
    client,
    activeGitHubProjectHost: host,
    projectMutating,
    projectCommentDraft: text,
    setProjectCommentDraft: setText,
    setProjectRowDetailError,
    setProjectMutating,
    reportProjectRowError,
    patchOpenProjectRowDetail,
    isProjectRowOpen
  } = model
  const [posting, setPosting] = useProjectRowCommentDraft(model.projectRowItem, `posting:${host}`)
  const scope = JSON.stringify([model.hostId, host, model.projectRowItem?.id])
  const latest = useRef<{ scope: string; text: string; client: typeof client } | null>(null)
  useLayoutEffect(() => {
    latest.current = { scope, text, client }
    return () => {
      latest.current = null
    }
  }, [scope, text, client])
  const busy = projectMutating || activePosts.has(scope)
  const retryId = busy || posting === NO_RECEIPT ? '' : posting.replace(/^pending:/, '')

  const addProjectRowComment = useCallback(
    async (row: GitHubProjectRow): Promise<void> => {
      if (!client || busy || activePosts.has(scope)) {
        return
      }
      const { number, repository } = row.content
      const slug = splitRepositorySlug(repository)
      const body = text.trim()
      if (!slug || !number || !body) {
        return
      }
      const postFailed = () => t('tasks.itemActions.addCommentFailed', 'Failed to add comment')
      activePosts.add(scope)
      setProjectMutating(true)
      setProjectRowDetailError('')
      let writeId = retryId
      let unconfirmed = Boolean(retryId)
      let replayed = false
      try {
        if (retryId) {
          setPosting(`pending:${retryId}`)
        }
        const prior = retryId
          ? await readRememberedWrite(client, method, retryId, lookupOptions)
          : null
        replayed = prior !== null
        const stillOpen = () => {
          const open = latest.current
          return open?.scope === scope && open.text === text && open.client === client
        }
        if (!prior && !stillOpen()) {
          return
        }
        unconfirmed = false
        const send = () =>
          sendRememberedWrite(
            client,
            { method, options: lookupOptions, reconnectWaitMs: lookupOptions.timeoutMs },
            async (target, clientWriteId) => {
              writeId = clientWriteId
              setPosting(`pending:${clientWriteId}`)
              // Save the id before sending when possible, without waiting on a stalled device store.
              await withTimeout(flushProjectRowCommentDraft(row), 2_000, undefined)
              if (!stillOpen()) {
                throw new Error(postFailed())
              }
              return githubProjectCommentWrite.request(
                target,
                { ...slug, host, number, body, clientWriteId },
                { timeoutMs: 30_000 }
              )
            }
          )
        const result = githubProjectCommentWrite.interpret(prior ?? (await send()).reply)
        if (!result.ok) {
          unconfirmed =
            result.ok === undefined || result.error?.reason === 'unexpected_rest_response'
          throw new Error(result.error?.message ?? postFailed())
        }
        if (!prior || sameCommentText(result.comment?.body ?? body, body)) {
          setText((current) => (current === text ? '' : current))
        } else {
          unconfirmed = true
        }
        if (result.comment && latest.current?.scope === scope) {
          const posted = { ...result.comment, body: result.comment.body ?? body }
          // A reconnect can already have loaded this comment.
          patchOpenProjectRowDetail(row, (detail) =>
            detail.comments.some((comment) => String(comment.id) === String(posted.id))
              ? detail
              : { ...detail, comments: [...detail.comments, posted] }
          )
        }
      } catch (err) {
        triggerError()
        unconfirmed ||= isWriteUnconfirmed(err) || err instanceof RpcIncompatibleReplyError
        if (!unconfirmed || !isProjectRowOpen(row)) {
          reportProjectRowError(
            row,
            unconfirmed ? unconfirmedPostNotice : err instanceof Error ? err.message : postFailed()
          )
        }
      } finally {
        activePosts.delete(scope)
        const kept = !unconfirmed ? '' : replayed ? NO_RECEIPT : writeId
        setPosting((current) => (current === `pending:${writeId}` ? kept : current))
        setProjectMutating(false)
      }
    },
    [client, busy, scope, text, retryId, host, setText, setPosting, t, unconfirmedPostNotice]
  )
  return {
    addProjectRowComment,
    projectMutating: busy,
    setProjectCommentDraft: (next: SetStateAction<string>) => {
      setText(next)
      // A pending restore must not attach the previous draft's receipt to newly typed text.
      if (next !== text) {
        setPosting('')
      }
    },
    projectRowDetailError:
      model.projectRowDetailError || (!busy && posting && text ? unconfirmedPostNotice : '')
  }
}
