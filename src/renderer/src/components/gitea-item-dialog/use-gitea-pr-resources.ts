import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import { translate } from '@/i18n/i18n'
import type {
  GiteaComment,
  GiteaPRFile,
  GiteaPRReviewComment,
  GiteaPullRequestDetail
} from '#shared/gitea/gitea-types'
import type { GiteaWorkspaceSelection } from './GiteaIssueWorkspace'
import { scoped } from './gitea-pr-request-scope'
import { useGiteaPrChecksRead } from './use-gitea-pr-checks-read'

/** A PR list read that can fail on its own and be retried without reloading the sheet. */
export type GiteaPrListRead = 'files' | 'comments' | 'reviewComments'

export function useGiteaPrResources(selection: GiteaWorkspaceSelection | null) {
  const requestRef = useRef(0)
  const detailReadRef = useRef(0)
  const item = selection?.item ?? null
  const scope = selection?.scope ?? null
  const [detail, setDetail] = useState<GiteaPullRequestDetail | null>(null)
  const [files, setFiles] = useState<GiteaPRFile[]>([])
  const { checks, loadChecks, resetChecks } = useGiteaPrChecksRead(scope)
  const headSha = detail?.headSha ?? ''
  const [comments, setCommentList] = useState<GiteaComment[]>([])
  const [reviewComments, setReviewCommentList] = useState<GiteaPRReviewComment[]>([])
  const [loading, setLoading] = useState(false)
  // A failed read must not look like an empty list, so each one keeps its own failure.
  const [failedReads, setFailedReads] = useState<ReadonlySet<GiteaPrListRead>>(() => new Set())

  const markRead = useCallback((read: GiteaPrListRead, failed: boolean) => {
    setFailedReads((current) => {
      if (current.has(read) === failed) {
        return current
      }
      const next = new Set(current)
      if (failed) {
        next.add(read)
      } else {
        next.delete(read)
      }
      return next
    })
  }, [])
  const setComments = useCallback(
    (value: GiteaComment[]) => {
      setCommentList(value)
      markRead('comments', false)
    },
    [markRead]
  )
  const setReviewComments = useCallback(
    (value: GiteaPRReviewComment[]) => {
      setReviewCommentList(value)
      markRead('reviewComments', false)
    },
    [markRead]
  )

  useEffect(() => {
    if (!selection || !item || !scope) {
      return
    }
    requestRef.current += 1
    const requestId = requestRef.current
    setDetail(null)
    setFiles([])
    resetChecks()
    setCommentList([])
    setReviewCommentList([])
    setFailedReads(new Set())
    setLoading(true)
    const detailRead = giteaApiFor(scope).prDetail(scoped(scope, { number: item.number }))
    // Files follow the detail, so the head we send back is never newer than the files on screen.
    const readFiles = () => giteaApiFor(scope).prFiles(scoped(scope, { number: item.number }))
    void Promise.allSettled([
      detailRead,
      detailRead.then(readFiles, readFiles),
      giteaApiFor(scope).issueComments(scoped(scope, { number: item.number })),
      giteaApiFor(scope).prReviewComments(scoped(scope, { number: item.number }))
    ])
      .then(([detailResult, filesResult, commentsResult, reviewsResult]) => {
        if (requestId !== requestRef.current) {
          return
        }
        const prDetail = detailResult.status === 'fulfilled' ? detailResult.value : null
        setDetail(prDetail)
        if (filesResult.status === 'fulfilled') {
          setFiles(filesResult.value)
        }
        if (commentsResult.status === 'fulfilled') {
          setCommentList(commentsResult.value)
        }
        if (reviewsResult.status === 'fulfilled') {
          setReviewCommentList(reviewsResult.value)
        }
        const listReads = [
          ['files', filesResult],
          ['comments', commentsResult],
          ['reviewComments', reviewsResult]
        ] as const
        setFailedReads(
          new Set(
            listReads.filter(([, result]) => result.status === 'rejected').map(([read]) => read)
          )
        )
        if (
          [detailResult, filesResult, commentsResult, reviewsResult].some(
            (result) => result.status === 'rejected'
          )
        ) {
          toast.error(
            translate('gitea.errors.loadPullRequest', 'Some pull request data could not be loaded.')
          )
        }
        loadChecks(prDetail?.headSha)
      })
      .finally(() => {
        if (requestId === requestRef.current) {
          setLoading(false)
        }
      })
    return () => {
      requestRef.current += 1
    }
  }, [selection, item, scope, loadChecks, resetChecks])

  /** Re-reads the PR, and its files and checks when the head moved. Resolves false if the read failed. */
  const reloadDetail = useCallback(async (): Promise<boolean> => {
    if (!item || !scope) {
      return true
    }
    const selectionId = requestRef.current
    const args = scoped(scope, { number: item.number })
    detailReadRef.current += 1
    const readId = detailReadRef.current
    // A stale read never replaces a newer one or a merge.
    const isCurrent = (): boolean =>
      readId === detailReadRef.current && selectionId === requestRef.current
    try {
      const next = await giteaApiFor(scope).prDetail(args)
      if (!next || !isCurrent()) {
        return true
      }
      if (next.headSha !== headSha) {
        // The new head is only shown, and so only approvable, together with its files.
        const nextFiles = await giteaApiFor(scope)
          .prFiles(args)
          .catch(() => null)
        if (!isCurrent()) {
          return true
        }
        setFiles(nextFiles ?? [])
        markRead('files', nextFiles === null)
        loadChecks(next.headSha)
      }
      setDetail((prev) => (prev?.state === 'merged' ? prev : next))
      return true
    } catch {
      return false
    }
  }, [headSha, item, loadChecks, markRead, scope])

  const markMerged = useCallback((): void => {
    detailReadRef.current += 1
    setDetail((prev) => (prev ? { ...prev, state: 'merged', merged: true } : prev))
  }, [])

  const retryRead = useCallback(
    (read: GiteaPrListRead): void => {
      if (!item || !scope) {
        return
      }
      const requestId = requestRef.current
      const detailReadId = detailReadRef.current
      // A file list read before a newer head arrived must not land under that head.
      const isCurrent = (): boolean =>
        requestId === requestRef.current &&
        (read !== 'files' || detailReadId === detailReadRef.current)
      const api = giteaApiFor(scope)
      const args = scoped(scope, { number: item.number })
      const reload =
        read === 'files'
          ? api.prFiles(args).then((value) => isCurrent() && setFiles(value))
          : read === 'comments'
            ? api.issueComments(args).then((value) => isCurrent() && setCommentList(value))
            : api.prReviewComments(args).then((value) => isCurrent() && setReviewCommentList(value))
      void reload.then(
        () => isCurrent() && markRead(read, false),
        () => isCurrent() && markRead(read, true)
      )
    },
    [item, scope, markRead]
  )

  return {
    detail,
    headSha,
    reloadDetail,
    markMerged,
    files,
    checks,
    comments,
    setComments,
    reviewComments,
    setReviewComments,
    failedReads,
    retryRead,
    loading
  }
}
