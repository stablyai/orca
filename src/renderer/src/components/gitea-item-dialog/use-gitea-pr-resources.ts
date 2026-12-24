import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import { translate } from '@/i18n/i18n'
import type {
  GiteaComment,
  GiteaPRCheck,
  GiteaPRFile,
  GiteaPRReviewComment,
  GiteaPullRequestDetail
} from '../../../../shared/gitea/gitea-types'
import type { GiteaWorkspaceSelection } from './GiteaIssueWorkspace'
import { scoped } from './gitea-pr-request-scope'

/** A PR list read that can fail on its own and be retried without reloading the sheet. */
export type GiteaPrListRead = 'files' | 'comments' | 'reviewComments'

export function useGiteaPrResources(selection: GiteaWorkspaceSelection | null) {
  const requestRef = useRef(0)
  const item = selection?.item ?? null
  const scope = selection?.scope ?? null
  const [detail, setDetail] = useState<GiteaPullRequestDetail | null>(null)
  const [files, setFiles] = useState<GiteaPRFile[]>([])
  // null until the checks read settles, so an empty list means "none reported", not "still loading".
  const [checks, setChecks] = useState<GiteaPRCheck[] | null>(null)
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
    setChecks(null)
    setCommentList([])
    setReviewCommentList([])
    setFailedReads(new Set())
    setLoading(true)
    void Promise.allSettled([
      giteaApiFor(scope).prDetail(scoped(scope, { number: item.number })),
      giteaApiFor(scope).prFiles(scoped(scope, { number: item.number })),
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
        if (!prDetail?.headSha) {
          setChecks([])
        } else {
          void giteaApiFor(scope)
            .prChecks(scoped(scope, { headSha: prDetail.headSha }))
            .then((result) => {
              if (requestId === requestRef.current) {
                setChecks(result)
              }
            })
            .catch(() => {
              // Why: keep checks state consistent and surface the failure.
              if (requestId === requestRef.current) {
                setChecks([])
                toast.error(
                  translate(
                    'auto.components.GiteaPullRequestWorkspace.c2d3e4f5a6',
                    'Failed to load PR checks.'
                  )
                )
              }
            })
        }
      })
      .finally(() => {
        if (requestId === requestRef.current) {
          setLoading(false)
        }
      })
    return () => {
      requestRef.current += 1
    }
  }, [selection, item, scope])

  const retryRead = useCallback(
    (read: GiteaPrListRead): void => {
      if (!item || !scope) {
        return
      }
      const requestId = requestRef.current
      const isCurrent = (): boolean => requestId === requestRef.current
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
    setDetail,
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
