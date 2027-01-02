import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useEffect } from 'react'
import type { GitLabWorkItem, GitLabWorkItemDetails } from '#shared/gitlab/gitlab-types'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'

export function useGitLabItemDetailsEffect(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState
): void {
  const { refreshNonce, setDetails, setError, setLoading } = state
  useEffect(() => {
    if (!item || !repoSelector) {
      setDetails(null)
      setLoading(false)
      setError(null)
      return
    }
    let stale = false
    setLoading(true)
    setError(null)
    void gitLabApiFor(repoSelector)
      .workItemDetails({
        ...repoSelector,
        iid: item.number,
        type: item.type,
        projectRef: item.projectRef
      })
      .then((data) => {
        if (stale) {
          return
        }
        if (!data) {
          // Main returns null for any failed read, not only a missing item.
          setError(
            translate(
              'auto.components.GitLabItemDialog.itemLoadFailed',
              'Could not load this item. Refresh to try again.'
            )
          )
          return
        }
        setDetails(data as GitLabWorkItemDetails)
      })
      .catch((err) => {
        if (!stale) {
          setError(readIpcErrorDetail(err) ?? String(err))
        }
      })
      .finally(() => {
        if (!stale) {
          setLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [item, refreshNonce, repoSelector, setDetails, setError, setLoading])
}

export function useGitLabItemScopeResetEffect(
  detailsOwner: string | null,
  state: GitLabItemDialogState
): void {
  const {
    setActionInFlight,
    setReviewerDraftId,
    setReviewerOptions,
    setReviewerOptionsLoading,
    setReviewerUpdating,
    setResolvingThreadId
  } = state
  // Reset shared item-scoped provider state here; unsent comments are stored per item instead.
  // Busy flags too: a write for the previous target no longer releases them once the target changes.
  useEffect(() => {
    setActionInFlight(null)
    setReviewerOptions(null)
    setReviewerOptionsLoading(false)
    setReviewerUpdating(false)
    setReviewerDraftId('')
    setResolvingThreadId(null)
  }, [
    detailsOwner,
    setActionInFlight,
    setReviewerDraftId,
    setReviewerOptions,
    setReviewerOptionsLoading,
    setReviewerUpdating,
    setResolvingThreadId
  ])
}
