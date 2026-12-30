import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { SourceControlReviewBase } from '../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'
import { translate } from '../../i18n/mobile-i18n'
import { hostQueryKey } from '../../query/host-query-key'
import { takeReadWake, useUserOpenRead } from '../../query/user-open-intent'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { markBranchBasesStale, sharedBaseRefReads } from '../branches/branch-base-queries'
import { baseRefReads, resolveMobileBranchBaseRefs } from '../branches/mobile-branch-base-ref'
import type { MobileGitHistoryResult } from './git-history-reply-schema'
import {
  appendMobileGitHistoryPage,
  fetchMobileGitHistory,
  gitHistoryOpenKey,
  readNextMobileGitHistoryPage,
  type MobileGitHistoryPages
} from './mobile-git-history'

type Loaded = {
  pages: MobileGitHistoryPages
  baseRef: string | null
  review: SourceControlReviewBase | null
  readAt: number
}

/** Reads the branch's commits page by page; reloads keep the shown pages until fresh ones land. */
export function useMobileGitHistoryPages({
  hostId,
  client,
  connState,
  worktreeId,
  checkout,
  head,
  review,
  refreshKey,
  refreshNonce
}: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  /** The full ref or detached commit listed; the commits last read are kept for it alone. */
  checkout: string
  head: string | null
  review: SourceControlReviewBase | null
  refreshKey: string
  refreshNonce: number
}) {
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  // Keep fetched pages, not formatted rows, so relative times follow a language switch.
  const keptKey = useMemo(
    () => hostQueryKey(hostId, 'git.history', target, { checkout }),
    [checkout, hostId, target]
  )
  // A second visit opens on the first page as last read, while it is read again.
  const [loaded, setLoaded] = useState<Loaded | null>(
    () => queryClient.getQueryData<Loaded>(keptKey) ?? null
  )
  const [error, setError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  // A pushed page covers the hub's Refresh, and desktop-side commits move no status key, so the list pulls itself.
  const [pulling, setPulling] = useState(false)
  const [moreState, setMoreState] = useState<'idle' | 'loading' | 'error'>('idle')
  const generation = useRef(0)
  const retryReadRef = useRef(0)
  // Paging waits for a first-page reload: its skip would count pages that reload is replacing.
  const reloadingFirstPage = useRef(false)

  useEffect(() => {
    if (!client || connState !== 'connected' || !worktreeId) {
      // Keep loaded rows visible through disconnection; a reload made offline is spent so the reconnect stays passive.
      retryReadRef.current = reloadNonce + refreshNonce
      return
    }
    const current = ++generation.current
    reloadingFirstPage.current = true
    // A noted open, Refresh or Retry; a reconnect, a moved HEAD or a shell remount stays passive.
    const wake = takeReadWake(
      retryReadRef,
      gitHistoryOpenKey(worktreeId),
      reloadNonce + refreshNonce
    )
    void (async () => {
      try {
        // The base PRs and rebases target; without one the host lists HEAD's whole history.
        // A failed lookup is a load failure; only a repo with no base gets HEAD's whole history.
        const readBaseRefs = () =>
          resolveMobileBranchBaseRefs(
            sharedBaseRefReads(queryClient, { hostId, client }, target) ??
              baseRefReads(client, worktreeId),
            { compareAgainstUpstream: false, review }
          )
        const readFrom = async (
          baseRef: string | null,
          fallback: string | null,
          mayWake?: boolean
        ): Promise<{ baseRef: string | null; result: MobileGitHistoryResult }> => {
          const result = await fetchMobileGitHistory(
            client,
            worktreeId,
            { baseRef, skip: 0 },
            mayWake
          )
          // The host lists no branch range for a base it lacks, such as a PR base never fetched.
          return !result.branch && fallback ? readFrom(fallback, null) : { baseRef, result }
        }
        const baseRefs = await readBaseRefs()
        let history = await readFrom(
          baseRefs.compareBaseRef,
          baseRefs.missingReviewBaseFallback,
          wake
        )
        // The passive base lookup was refused by the distro this read just started; ask once more.
        const started =
          wake && baseRefs.defaultBaseRefused ? await readBaseRefs().catch(() => null) : null
        if (started?.compareBaseRef) {
          history = await readFrom(started.compareBaseRef, started.missingReviewBaseFallback)
        }
        if (generation.current === current) {
          reloadingFirstPage.current = false
          setPulling(false)
          // Rows stay up through a refetch; only fresh history clears an earlier failure.
          setError(null)
          setMoreState('idle')
          const read: Loaded = {
            pages: appendMobileGitHistoryPage(null, history.result),
            baseRef: history.baseRef,
            review,
            readAt: Date.now()
          }
          setLoaded(read)
          // The computer may have switched branches since the status that named this one.
          if (head && history.result.currentRef?.revision === head) {
            queryClient.setQueryData(keptKey, read)
          }
        }
      } catch (err) {
        if (generation.current === current) {
          reloadingFirstPage.current = false
          setPulling(false)
          setError(
            err instanceof Error
              ? err.message
              : translate('sourceControl.gitHistoryList.loadFailed', 'Failed to load history')
          )
        }
      }
    })()
    // A disconnect or reload retires this load and any page in flight, so a late failure cannot hide kept rows.
    return () => {
      generation.current += 1
      reloadingFirstPage.current = false
      setMoreState((prev) => (prev === 'loading' ? 'idle' : prev))
    }
  }, [
    client,
    connState,
    head,
    hostId,
    keptKey,
    queryClient,
    reloadNonce,
    refreshKey,
    refreshNonce,
    review,
    target,
    worktreeId
  ])
  useUserOpenRead(
    gitHistoryOpenKey(worktreeId),
    client !== null && connState === 'connected' && worktreeId !== ''
  )

  // Scrolling pages on its own; after a failed page only the footer's Retry asks again.
  const loadMore = useCallback(
    (retry = false) => {
      if (
        !client ||
        connState !== 'connected' ||
        !loaded?.pages.hasMore ||
        moreState === 'loading' ||
        (moreState === 'error' && !retry) ||
        reloadingFirstPage.current
      ) {
        return
      }
      const current = generation.current
      setMoreState('loading')
      const { baseRef, pages } = loaded
      void (async () => {
        try {
          const nextPages = await readNextMobileGitHistoryPage(
            pages,
            (skip) =>
              // Only the footer's Retry may wake WSL. A range reload stays passive.
              fetchMobileGitHistory(client, worktreeId, { baseRef, skip }, skip !== 0 && retry),
            () => generation.current === current
          )
          if (nextPages && generation.current === current) {
            setMoreState('idle')
            const readAt = Date.now()
            setLoaded((prev) =>
              prev?.pages === pages
                ? {
                    ...prev,
                    pages: nextPages,
                    // A changed branch is read again from its first page, which replaces every row.
                    readAt: nextPages.items[0] === pages.items[0] ? prev.readAt : readAt
                  }
                : prev
            )
          }
        } catch {
          if (generation.current === current) {
            setMoreState('error')
          }
        }
      })()
    },
    [client, connState, loaded, moreState, worktreeId]
  )

  const reload = useCallback(() => {
    markBranchBasesStale(queryClient, hostId, target)
    setReloadNonce((n) => n + 1)
  }, [hostId, queryClient, target])
  const pull = useCallback(() => {
    setPulling(true)
    reload()
  }, [reload])
  const clearError = useCallback(() => setError(null), [])

  return { loaded, error, pulling, moreState, loadMore, reload, pull, clearError }
}
