import { useAppStateViewActive, useAppStateValue } from '@/store/retained-views/app-state-view'
import { useSourceControlScope } from '../../source-control/panel/worktree-scope'
import { translate } from '@/i18n/i18n'
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getRuntimeRepoBaseRefDefault,
  searchRuntimeRepoBaseRefDetails
} from '@/runtime/source-control/references/runtime-repo-client'
import { normalizeCreateReviewBaseSearchResults } from '#shared/source-control/hosted-review/hosted-review-refs'

type CreatePullRequestBaseRefDiscoveryOptions = {
  open: boolean
  repoId: string
  repoHostId?: ExecutionHostId | null
  base: string
  baseQuery: string
  setBase: Dispatch<SetStateAction<string>>
  setBaseResults: Dispatch<SetStateAction<string[]>>
  setBaseSearchPending: Dispatch<SetStateAction<boolean>>
  setBaseSearchError: Dispatch<SetStateAction<string | null>>
}

export function useCreatePullRequestBaseRefDiscovery({
  open,
  repoId,
  repoHostId: explicitRepoHostId,
  base,
  baseQuery,
  setBase,
  setBaseResults,
  setBaseSearchPending,
  setBaseSearchError
}: CreatePullRequestBaseRefDiscoveryOptions): string | null {
  const viewActive = useAppStateViewActive()
  const scope = useSourceControlScope()
  // Refs belong to the repo owner, which may differ from the focused host.
  const fallbackRepoHostId = useAppStateValue((s) => {
    if (explicitRepoHostId) {
      return null
    }
    const repo = findRepoForHost(s.repos, repoId, {
      settings: s.settings,
      hostId: scope?.executionHostId
    })
    return repo ? getRepoExecutionHostId(repo) : null
  })
  const repoHostId = repoId ? (explicitRepoHostId ?? fallbackRepoHostId) : null
  // Stamp host and repo so an old default cannot leak across twins or suppress stacked-PR lookup.
  const [repoDefault, setRepoDefault] = useState<{
    hostId: ExecutionHostId
    repoId: string
    baseRef: string
  } | null>(null)
  const repoDefaultBaseRef =
    repoHostId && repoDefault?.hostId === repoHostId && repoDefault.repoId === repoId
      ? repoDefault.baseRef
      : null

  // Resolve the repo default separately; eligibility’s defaultBaseRef can be the worktree’s own base.
  useEffect(() => {
    // Cache the stable repo default to avoid an RPC on every composer opening.
    if (!viewActive || !open || repoDefaultBaseRef || !repoHostId) {
      return
    }
    let stale = false
    void getRuntimeRepoBaseRefDefault(repoHostId, repoId)
      .then((result) => {
        if (!stale && result.defaultBaseRef) {
          setRepoDefault({ hostId: repoHostId, repoId, baseRef: result.defaultBaseRef })
        }
      })
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [open, repoDefaultBaseRef, repoHostId, repoId, viewActive])

  useEffect(() => {
    if (!viewActive || !open || base || !repoDefaultBaseRef) {
      return
    }
    setBase(repoDefaultBaseRef)
  }, [base, open, repoDefaultBaseRef, setBase, viewActive])

  useEffect(() => {
    if (!viewActive || !open || !repoHostId || baseQuery.trim().length < 2) {
      setBaseResults([])
      setBaseSearchPending(false)
      setBaseSearchError(null)
      return
    }
    let stale = false
    setBaseSearchPending(true)
    setBaseSearchError(null)
    const timer = window.setTimeout(() => {
      void searchRuntimeRepoBaseRefDetails(repoHostId, repoId, baseQuery.trim(), 20)
        .then((results) => {
          if (!stale) {
            setBaseResults(normalizeCreateReviewBaseSearchResults(results))
            setBaseSearchError(null)
          }
        })
        .catch(() => {
          if (!stale) {
            setBaseResults([])
            setBaseSearchError(
              translate(
                'auto.components.right.sidebar.CreatePullRequest.branchDiscoveryFailed',
                'Branch discovery failed.'
              )
            )
          }
        })
        .finally(() => {
          if (!stale) {
            setBaseSearchPending(false)
          }
        })
    }, 200)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [
    baseQuery,
    viewActive,
    open,
    repoHostId,
    repoId,
    setBaseResults,
    setBaseSearchError,
    setBaseSearchPending
  ])

  return repoDefaultBaseRef
}
