import { useEffect, useState } from 'react'
import { hashKey, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../src/shared/sidebar-list/feed/sidebar-inputs-switch'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import { savePinnedIds } from '../../storage/preferences'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import {
  WorktreeCatalogReadError,
  type WorktreeCatalogSnapshot
} from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { areWorktreeListsEqual } from '../../worktree/catalog/worktree-list-snapshot'
import {
  clearConfirmedActiveWorktreeIdentity,
  retainLiveSleptWorktreeIdentities
} from '../../worktree/row-presentation/worktree-host-row-identity'
import type { HostScreenState } from '../use-host-screen-state'
import { hostWorktreeCatalogKey } from './host-list-queries'
import { hostCatalogFailure, worktreeDisplayComplete } from './host-worktree-display'
import type { useHostWorktreeCatalogLoad } from './host-worktree-catalog-load'
import { hostCatalogDependencies } from '../workspace-list/host-catalog-dependencies'

export function useDisplayedWorktreeCatalog(args: {
  catalog: UseQueryResult<WorktreeCatalogSnapshot>
  client: RpcClient | null
  connState: ConnectionState
  hostId: string | undefined
  state: HostScreenState
  load: ReturnType<typeof useHostWorktreeCatalogLoad>
  modalAnswer?: { hostId: string; updateCount: number }
}): boolean {
  const { catalog, client, connState, hostId, state, load, modalAnswer } = args
  const queryClient = useQueryClient()
  const [admittedHost, setAdmittedHost] = useState<string>()
  const {
    setActionError,
    setCatalogError,
    setLastKnownWorktrees,
    setOptimisticActiveWorktreeIdentity,
    setPinnedIds,
    setSleptIds,
    setWorktreeDisplay,
    showNewWorktree,
    worktreeDisplay
  } = state

  // A query success can arrive while the modal is holding an older display.
  useEffect(() => {
    if (!hostId) {
      return
    }
    const catalogHash = hashKey(hostWorktreeCatalogKey(hostId))
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.query.queryHash === catalogHash &&
        event.action.type === 'success' &&
        !event.action.manual
      ) {
        setAdmittedHost(hostId)
      }
    })
  }, [queryClient, hostId])

  useEffect(() => {
    const snapshot = catalog.data
    if (
      !snapshot ||
      !hostId ||
      (catalog.status === 'error' && catalog.dataUpdatedAt <= (worktreeDisplay.readAt ?? 0))
    ) {
      return
    }
    const owner = snapshot.paged ?? snapshot.legacy
    const sessionMatches = !owner || (!!client && owner.connection === pageConnectionStamp(client))
    const restored =
      !sessionMatches ||
      holdsRestoredHostQueryData(queryClient, hashKey(hostWorktreeCatalogKey(hostId)))
    if (
      showNewWorktree &&
      (modalAnswer?.hostId !== hostId ||
        modalAnswer.updateCount !==
          queryClient.getQueryState(hostWorktreeCatalogKey(hostId))?.dataUpdateCount)
    ) {
      return
    }
    const rows = areWorktreeListsEqual(worktreeDisplay.rows, snapshot.worktrees)
      ? worktreeDisplay.rows
      : [...snapshot.worktrees]
    setWorktreeDisplay({
      rows,
      listing: snapshot.listing,
      source: restored ? 'restored' : snapshot.paged ? 'live' : 'legacy',
      readAt: catalog.dataUpdatedAt
    })
    setLastKnownWorktrees(rows)
    if (restored) {
      return
    }
    setCatalogError(null)
    setActionError('')
    setOptimisticActiveWorktreeIdentity((pending) =>
      clearConfirmedActiveWorktreeIdentity(pending, rows)
    )
    setSleptIds((current) => retainLiveSleptWorktreeIdentities(current, rows, false))
    if (!ORCA_SIDEBAR_INPUTS_IS_MAIN) {
      const pinned = new Set(rows.filter((row) => row.isPinned).map((row) => row.worktreeId))
      setPinnedIds((current) => {
        if (pinned.size === current.size && [...pinned].every((id) => current.has(id))) {
          return current
        }
        void savePinnedIds(hostId, pinned)
        return pinned
      })
    }
  }, [catalog.data, catalog.dataUpdatedAt, client, connState, hostId, modalAnswer, showNewWorktree])

  const transient = load.transient
  useEffect(() => {
    if (!transient || showNewWorktree) {
      return
    }
    setWorktreeDisplay((current) =>
      current.source === 'transient' || (current.source === 'restored' && current.rows.length === 0)
        ? { source: 'transient', rows: transient }
        : current
    )
  }, [transient, showNewWorktree, setWorktreeDisplay])

  useEffect(() => {
    if (catalog.status !== 'error' || isHostNotConnectedError(catalog.error)) {
      return
    }
    const code =
      catalog.error instanceof WorktreeCatalogReadError
        ? catalog.error.code
        : catalog.error instanceof RpcIncompatibleReplyError
          ? 'invalid_response'
          : 'network_error'
    if (code === 'not_connected') {
      return
    }
    const error = hostCatalogFailure(catalog.error, code)
    const origin = load.failure
    const silent =
      origin !== undefined &&
      origin.error === catalog.error &&
      origin.intent === 'background' &&
      error.retryable &&
      worktreeDisplay.source === 'live' &&
      worktreeDisplayComplete(worktreeDisplay) &&
      hostCatalogDependencies(worktreeDisplay, state.answeredDesktopRepos).mismatched.size === 0
    if (!silent) {
      setCatalogError(error)
    }
  }, [catalog.status, catalog.errorUpdatedAt])

  return (
    !!hostId &&
    (admittedHost === hostId ||
      (catalog.isSuccess &&
        catalog.isFetchedAfterMount &&
        !holdsRestoredHostQueryData(queryClient, hashKey(hostWorktreeCatalogKey(hostId)))))
  )
}
