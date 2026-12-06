import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { hashKey, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../src/shared/sidebar-list/feed/sidebar-inputs-switch'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import { savePinnedIds } from '../../storage/preferences'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-read-error'
import {
  clearConfirmedActiveWorktreeIdentity,
  retainLiveSleptWorktreeIdentities
} from '../../worktree/row-presentation/worktree-host-row-identity'
import type { HostScreenState } from '../use-host-screen-state'
import { hostWorktreeCatalogKey } from './host-list-queries'
import { hostCatalogFailure, type WorktreeCatalogModalAnswer } from './host-worktree-display'
import { advanceHostWorktreeDisplay } from './host-worktree-display-disposition'
import { useNonHostedWorktreePrefix } from './use-non-hosted-worktree-prefix'
import type { useHostWorktreeCatalogLoad } from './host-worktree-catalog-load'

export function useDisplayedWorktreeCatalog(args: {
  catalog: UseQueryResult<WorktreeCatalogSnapshot>
  client: RpcClient | null
  connState: ConnectionState
  hostId: string | undefined
  state: HostScreenState
  load: ReturnType<typeof useHostWorktreeCatalogLoad>
  modalAnswer?: WorktreeCatalogModalAnswer
}): boolean {
  const { catalog, client, connState, hostId, state, load, modalAnswer } = args
  const queryClient = useQueryClient()
  const [admission, setAdmission] = useState({ hostId, admitted: false })
  if (admission.hostId !== hostId) {
    setAdmission({ hostId, admitted: false })
  }
  const {
    setActionError,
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
        setAdmission((current) =>
          current.hostId === hostId && !current.admitted ? { hostId, admitted: true } : current
        )
      }
    })
  }, [queryClient, hostId])

  const connection = client ? pageConnectionStamp(client) : undefined
  const nativePrefix = useNonHostedWorktreePrefix({
    client: Platform.OS === 'web' && client?.getShellHostStatus ? null : client,
    hostId,
    catalog,
    display: worktreeDisplay
  })
  const transient = load.transient
  const transientRows =
    nativePrefix ?? (transient?.connection === connection ? transient?.rows : undefined)
  const answeredRepos = state.answeredDesktopRepos
  const contradictions = state.catalogDependencies.contradictions
  useEffect(() => {
    if (!hostId) {
      return
    }
    const key = hostWorktreeCatalogKey(hostId)
    const queryState = queryClient.getQueryState(key)
    const snapshot = catalog.data
    const authority = snapshot?.paged ?? snapshot?.legacy
    const restored =
      (authority !== undefined && authority.connection !== connection) ||
      holdsRestoredHostQueryData(queryClient, hashKey(key))
    const origin = load.failure
    const currentFailure =
      !client?.getShellHostStatus ||
      (origin?.error === catalog.error && origin?.connection === connection)
    const code =
      catalog.error instanceof WorktreeCatalogReadError
        ? catalog.error.code
        : catalog.error instanceof RpcIncompatibleReplyError
          ? 'invalid_response'
          : 'network_error'
    const failure =
      catalog.status === 'error' &&
      currentFailure &&
      code !== 'not_connected' &&
      !isHostNotConnectedError(catalog.error)
        ? hostCatalogFailure(catalog.error, code)
        : undefined

    const next = advanceHostWorktreeDisplay({
      display: worktreeDisplay,
      owner: {
        hostId,
        connection,
        dataUpdateCount: queryState?.dataUpdateCount,
        errorUpdateCount: queryState?.errorUpdateCount
      },
      modalOpen: showNewWorktree,
      modalAnswer,
      snapshot: snapshot && { value: snapshot, restored, readAt: catalog.dataUpdatedAt },
      disposition: failure
        ? { kind: 'failure', error: failure, background: origin?.intent === 'background' }
        : catalog.status === 'success'
          ? { kind: 'success' }
          : { kind: 'pending' },
      transientRows,
      answeredRepos,
      contradictions
    })
    if (next.display !== worktreeDisplay) {
      setWorktreeDisplay(next.display)
    }
    if (next.lastKnownRows) {
      setLastKnownWorktrees(next.lastKnownRows)
    }
    const rows = next.admittedRows
    if (!rows) {
      return
    }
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
  }, [
    catalog.data,
    catalog.dataUpdatedAt,
    catalog.error,
    catalog.errorUpdatedAt,
    catalog.status,
    client,
    connState,
    connection,
    hostId,
    load.failure,
    modalAnswer,
    showNewWorktree,
    transientRows
  ])

  return (
    !!hostId &&
    ((admission.hostId === hostId && admission.admitted) ||
      (catalog.isSuccess &&
        catalog.isFetchedAfterMount &&
        !holdsRestoredHostQueryData(queryClient, hashKey(hostWorktreeCatalogKey(hostId)))))
  )
}
