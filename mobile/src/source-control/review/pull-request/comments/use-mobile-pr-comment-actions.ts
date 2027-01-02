import { useCallback, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { GitHubPrRepoSlug } from '../../github-operations/github-pr-repo-slug'
import { useHostMutation } from '../../../../query/host-mutation'
import { randomV4Uuid } from '../../../../platform/random-v4-uuid'
import { triggerError, triggerSelection } from '../../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  buildAddRootCommentParams,
  buildDeleteCommentParams,
  buildEditCommentParams,
  buildReplyParams,
  buildResolveParams
} from './pr-comment-actions'
import {
  forgetPrCommentWrite,
  prCommentTarget,
  prCommentWrite,
  type PrCommentWrite
} from './pr-comment-writes'
import type { PrQueryScope } from '../mobile-pr-queries'
import { workspaceDraftRowKey } from '../../../../drafts/durable-draft-rows'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'
import type { PrThreadActions } from './PrThreadRow'
import { usePendingPrPosts } from './use-pending-pr-posts'

type PrCommentActionsInput = {
  provider?: PrSidebarProvider
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  prNumber: number
  prRepo?: GitHubPrRepoSlug | null
  gitlabProject?: GitLabProjectRef | null
  /** The shown PR's reads; a write patches its cached comments and re-reads only them. */
  queries: PrQueryScope | null
}

// Track busy state per comment so one write cannot disable unrelated reply/resolve controls.
function replyKey(commentId: number): string {
  return `reply:${commentId}`
}
function resolveKey(threadId: string): string {
  return `resolve:${threadId}`
}
function editKey(commentId: number): string {
  return `edit:${commentId}`
}
function deleteKey(commentId: number): string {
  return `delete:${commentId}`
}
const ROOT_KEY = 'root'

// A fork's #N and upstream #N keep separate drafts; null is a new root comment.
function usePrCommentDraftKey({
  provider = 'github',
  hostId,
  worktreeId,
  prNumber,
  prRepo,
  gitlabProject = null
}: PrCommentActionsInput) {
  const executionHost = useWorkspaceExecutionHost()
  return useCallback(
    (commentId: number | null, edit?: 'edit'): string | null => {
      if (prNumber <= 0) {
        return null
      }
      const repo =
        provider === 'gitlab'
          ? gitlabProject
            ? `gitlab:${gitlabProject.host}/${gitlabProject.path}`
            : 'gitlab'
          : prRepo
            ? `${prRepo.host ?? ''}/${prRepo.owner}/${prRepo.repo}`
            : ''
      return workspaceDraftRowKey(
        'prComment',
        { hostId, executionHost, worktreeId },
        `${repo}#${prNumber}#${commentId ?? 'new'}${edit ? '#edit' : ''}`
      )
    },
    [executionHost, gitlabProject, hostId, prNumber, prRepo, provider, worktreeId]
  )
}

export function useMobilePrCommentActions(input: PrCommentActionsInput) {
  const t = useMobileTranslation()
  const {
    provider = 'github',
    hostId,
    client,
    connState,
    worktreeId,
    prNumber,
    prRepo,
    gitlabProject = null,
    queries
  } = input
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [errors, setErrors] = useState<
    ReadonlyMap<string | null, string | { kind: 'actionFailed' }>
  >(() => new Map())
  const [postedIds, setPostedIds] = useState<readonly number[]>([])
  // Guard against overlapping fires of the same key (double-tap before the write settles).
  const inFlightRef = useRef<Set<string>>(new Set())
  const queryClient = useQueryClient()
  const { mutate, blockedOffline } = useHostMutation(prCommentWrite, { hostId, client })
  const ready = client !== null && connState === 'connected' && !blockedOffline
  const target = useMemo(() => prCommentTarget(queries), [queries])
  const draftKey = usePrCommentDraftKey(input)
  // A branch switch changes the PR under this hook, so busy and error state name the PR written to.
  const pr = draftKey(null)
  const onPr = useCallback((key: string) => JSON.stringify([pr, key]), [pr])
  const error = errors.get(pr) ?? null
  const { pendingPosts, showPending } = usePendingPrPosts(pr)

  const setBusy = useCallback((key: string, busy: boolean) => {
    setBusyKeys((prev) => {
      const next = new Set(prev)
      if (busy) {
        next.add(key)
      } else {
        next.delete(key)
      }
      return next
    })
  }, [])

  const clearError = useCallback(() => {
    setErrors((prev) => {
      if (!prev.has(pr)) {
        return prev
      }
      const next = new Map(prev)
      next.delete(pr)
      return next
    })
  }, [pr])

  const run = useCallback(
    async (key: string, change: PrCommentWrite): Promise<boolean> => {
      const held = onPr(key)
      if (!ready || inFlightRef.current.has(held)) {
        return false
      }
      inFlightRef.current.add(held)
      setBusy(held, true)
      clearError()
      triggerSelection()
      const pending = showPending(change)
      try {
        const { commentId, comments } = await mutate({
          provider,
          worktreeId,
          prNumber,
          prRepo: prRepo ?? null,
          gitlabProject,
          target,
          write: change,
          clientWriteId: randomV4Uuid(),
          onPosted: pending?.posted
        })
        if (commentId !== undefined) {
          setPostedIds((ids) => [...ids, commentId])
        }
        if (pending && target && !comments?.length) {
          // Posted, but its re-read failed: it stays drawn until the full read that follows.
          void queryClient
            .refetchQueries({ queryKey: target.key, exact: true }, { cancelRefetch: false })
            .finally(() => {
              // If that failed too, its id lets the real comment take its place whenever a read brings it.
              const missing = queryClient.getQueryState(target.key)?.isInvalidated === true
              if (commentId === undefined || !missing) {
                pending.end()
              }
            })
        } else {
          pending?.end()
        }
        return true
      } catch (err) {
        pending?.end()
        // Contain refusals as false with feedback; callers rely on the boolean contract.
        triggerError()
        setErrors((prev) =>
          new Map(prev).set(pr, err instanceof Error ? err.message : { kind: 'actionFailed' })
        )
        return false
      } finally {
        forgetPrCommentWrite(target, change)
        inFlightRef.current.delete(held)
        setBusy(held, false)
      }
    },
    [
      clearError,
      gitlabProject,
      mutate,
      onPr,
      pr,
      prNumber,
      prRepo,
      provider,
      queryClient,
      ready,
      setBusy,
      showPending,
      target,
      worktreeId
    ]
  )

  const reply = useCallback(
    (comment: PRComment, body: string) =>
      run(replyKey(comment.id), {
        kind: 'reply',
        params: buildReplyParams(prNumber, comment, body)
      }),
    [prNumber, run]
  )

  const toggleResolve = useCallback(
    (comment: PRComment) => {
      const params = buildResolveParams(comment)
      if (!params) {
        return Promise.resolve(false)
      }
      return run(resolveKey(params.threadId), { kind: 'resolve', params })
    },
    [run]
  )

  const addRootComment = useCallback(
    (body: string) =>
      run(ROOT_KEY, { kind: 'root', params: buildAddRootCommentParams(prNumber, body) }),
    [prNumber, run]
  )

  const editComment = useCallback(
    (commentId: number, body: string) => {
      if (!prRepo) {
        return Promise.resolve(false)
      }
      return run(editKey(commentId), {
        kind: 'edit',
        params: buildEditCommentParams(prRepo, commentId, body)
      })
    },
    [prRepo, run]
  )

  const deleteComment = useCallback(
    (commentId: number) => {
      if (!prRepo) {
        return Promise.resolve(false)
      }
      return run(deleteKey(commentId), {
        kind: 'delete',
        params: buildDeleteCommentParams(prRepo, commentId)
      })
    },
    [prRepo, run]
  )

  const isReplyBusy = useCallback(
    (commentId: number) => busyKeys.has(onPr(replyKey(commentId))),
    [busyKeys, onPr]
  )
  const isResolveBusy = useCallback(
    (threadId: string) => busyKeys.has(onPr(resolveKey(threadId))),
    [busyKeys, onPr]
  )
  const isEditBusy = useCallback(
    (commentId: number) => busyKeys.has(onPr(editKey(commentId))),
    [busyKeys, onPr]
  )
  const isDeleteBusy = useCallback(
    (commentId: number) => busyKeys.has(onPr(deleteKey(commentId))),
    [busyKeys, onPr]
  )
  // The object returned below is new on every render, so rows take this one.
  const threadActions = useMemo(
    () => ({
      reply,
      toggleResolve,
      editComment,
      deleteComment,
      isReplyBusy,
      isResolveBusy,
      isEditBusy,
      isDeleteBusy,
      draftKey,
      postedIds,
      pendingPosts
    }),
    [
      reply,
      toggleResolve,
      editComment,
      deleteComment,
      isReplyBusy,
      isResolveBusy,
      isEditBusy,
      isDeleteBusy,
      draftKey,
      postedIds,
      pendingPosts
    ]
  )

  return {
    ready,
    hasPendingWrites: useCallback(() => inFlightRef.current.size > 0, []),
    error:
      typeof error === 'string' || error === null
        ? error
        : t('session.usePrCommentActions.actionFailed', 'Comment action failed'),
    clearError,
    isRootBusy: busyKeys.has(onPr(ROOT_KEY)),
    /** The person's own new comments and replies, oldest first. */
    postedIds,
    pendingPosts,
    draftKey,
    addRootComment,
    toggleResolve,
    threadActions
  }
}

type MobilePrCommentActions = ReturnType<typeof useMobilePrCommentActions>

/** The row and thread callbacks, stable so a row re-renders only when its own thread changes. */
export function usePrThreadActions(
  actions: MobilePrCommentActions | undefined,
  prRepo: GitHubPrRepoSlug | null | undefined,
  provider: PrSidebarProvider = 'github'
): PrThreadActions | undefined {
  const threadActions = actions?.threadActions
  return useMemo<PrThreadActions | undefined>(
    () => threadActions && { ...threadActions, provider, prRepo: prRepo ?? null },
    [threadActions, prRepo, provider]
  )
}
