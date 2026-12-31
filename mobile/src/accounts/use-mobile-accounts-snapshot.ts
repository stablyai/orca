import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { normalizeProviderAccountOrder } from '#shared/agent-accounts/provider-account-order'
import { errorMessage } from '#shared/errors/error-message'
import { AccountsSnapshotError, decodeAccountsSnapshot } from './accounts-snapshot'
import type { AccountsSnapshot } from './accounts-snapshot'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { askableRead } from '../query/askable-reads'
import { holdsRestoredHostQueryData } from '../query/host-query-persistence'
import { useHostQuery } from '../query/host-query'
import { hostReadClient } from '../query/host-read-client'
import { readAhead } from '../query/read-ahead'
import { setScreenReadAhead } from '../query/screen-read-ahead'
import { useHostEventStreamReady } from '../query/host-event-router'
import { HostSettingsChangeEventsContext } from '../query/settings-query-signal'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  accountsSnapshotKey,
  accountsSnapshotOptions,
  subscribeAccountsSnapshots,
  withoutAccountUsage
} from './accounts-snapshot-stream'
import {
  ACCOUNTS_HOST_TARGET,
  accountOrderQuery,
  NO_ACCOUNT_ORDER_INPUT
} from './mobile-provider-account-order'

// One plain read for a page about to open, which leaves usage as the computer last had it. The open page's stream wins.
setScreenReadAhead('accounts', async (queryClient, { hostId, client }) => {
  const key = accountsSnapshotKey(hostId)
  const isUnread = () =>
    // Null is an answer too: a snapshot this phone can't read.
    queryClient.getQueryData(key) === undefined ||
    holdsRestoredHostQueryData(queryClient, hashKey(key))
  const reply = isUnread()
    ? await readAhead(client, () =>
        hostReadClient(client).sendRequest('accounts.list', { refreshUsage: false })
      )
    : null
  if (reply?.ok && isUnread()) {
    queryClient.setQueryData(key, decodeAccountsSnapshot(reply.result))
  }
})

/**
 * One host's accounts: the last stored snapshot at once, then the desktop's stream, or `accounts.list` when the
 * stream fails. Usage shows only from a read this visit made, and stays while the connection is out; anything older
 * shows accounts alone.
 */
export function useMobileAccountsSnapshot({
  hostId,
  client,
  connState,
  lastConnectedAt
}: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  lastConnectedAt: number | null
}) {
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const { data, dataUpdatedAt } = useQuery(accountsSnapshotOptions(hostId))
  const settingsEventsSupported = useContext(HostSettingsChangeEventsContext)
  const orderSignalled = useHostEventStreamReady(
    settingsEventsSupported ? hostId : undefined,
    settingsEventsSupported ? client : null
  )
  const {
    data: savedOrder,
    dataUpdatedAt: orderReadAt,
    refetch: refreshOrder
  } = useHostQuery(
    accountOrderQuery,
    { hostId, client },
    ACCOUNTS_HOST_TARGET,
    NO_ACCOUNT_ORDER_INPUT,
    { enabled: connState === 'connected', staleTime: orderSignalled ? Infinity : undefined }
  )
  const orderState =
    connState === 'connected' && lastConnectedAt !== null && orderReadAt >= lastConnectedAt
      ? savedOrder
      : undefined
  const order = orderState?.order
  // Dated by when its read was sent, so a failure from an earlier connection doesn't outlive it.
  const [failure, setFailure] = useState<{ message: string; at: number } | null>(null)
  const latestRefresh = useRef(0)
  const reading = useRef(false)
  // Data this screen didn't read itself, such as a previous visit's in the same document, can't vouch for usage.
  const [mountedAt] = useState(Date.now)

  const acceptSnapshot = useCallback(
    (nextSnapshot: AccountsSnapshot) => {
      queryClient.setQueryData(accountsSnapshotKey(hostId), nextSnapshot)
      setFailure(null)
    },
    [hostId, queryClient]
  )
  const rejectInvalidSnapshot = useCallback(
    (readAt = Date.now()) => {
      // Fail closed on unrecognized snapshot: stale data can expose finite reset for wrong account.
      queryClient.setQueryData(accountsSnapshotKey(hostId), null)
      setFailure({
        message: t('accounts.screen.invalidSnapshot', 'Invalid accounts snapshot from host'),
        at: readAt
      })
    },
    [hostId, queryClient, t]
  )

  const refresh = useCallback(async () => {
    if (!client) {
      return
    }
    const refreshId = ++latestRefresh.current
    reading.current = true
    const sentAt = Date.now()
    const snapshotKey = accountsSnapshotKey(hostId)
    const updatesAtSend = queryClient.getQueryState(snapshotKey)?.dataUpdateCount
    // A later refresh answers for this one, and after a reconnect the new connection's stream does.
    const superseded = () =>
      refreshId !== latestRefresh.current || (client.getLastConnectedAt() ?? 0) > sentAt
    const updatedSince = () =>
      queryClient.getQueryState(snapshotKey)?.dataUpdateCount !== updatesAtSend &&
      !holdsRestoredHostQueryData(queryClient, hashKey(snapshotKey))
    try {
      const res = await askableRead(() => client.sendRequest('accounts.list'))
      if (superseded()) {
        return
      }
      if (res.ok && updatedSince()) {
        // The stream's newer answer stands, and an invalid one still needs its error.
        if (queryClient.getQueryData(snapshotKey)) {
          setFailure(null)
        } else {
          rejectInvalidSnapshot()
        }
      } else if (res.ok) {
        acceptSnapshot(decodeAccountsSnapshot(res.result))
      } else {
        setFailure({ message: res.error.message, at: sentAt })
      }
    } catch (e) {
      if (superseded()) {
        return
      }
      if (e instanceof AccountsSnapshotError) {
        rejectInvalidSnapshot(sentAt)
      } else {
        setFailure({ message: errorMessage(e), at: sentAt })
      }
    } finally {
      if (refreshId === latestRefresh.current) {
        reading.current = false
      }
    }
  }, [acceptSnapshot, client, hostId, queryClient, rejectInvalidSnapshot])

  const refreshAll = useCallback(async () => {
    await Promise.all([refresh(), refreshOrder()])
  }, [refresh, refreshOrder])

  // Stream desktop poll/account-switch updates, falling back to one-shot accounts.list on subscription error.
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    return subscribeAccountsSnapshots(client, {
      onSnapshot: acceptSnapshot,
      onInvalidSnapshot: () => rejectInvalidSnapshot(),
      onStreamError: () => void refresh()
    })
  }, [acceptSnapshot, client, connState, refresh, rejectInvalidSnapshot])

  // Only this visit's own read shows usage. A stored snapshot never does, whatever its date: native Home writes it
  // from its own stream, possibly after this connect or on a clock since set back.
  const readHere =
    data != null &&
    !holdsRestoredHostQueryData(queryClient, hashKey(accountsSnapshotKey(hostId))) &&
    dataUpdatedAt >= mountedAt
  const live =
    readHere &&
    connState === 'connected' &&
    lastConnectedAt !== null &&
    dataUpdatedAt >= lastConnectedAt
  const snapshot = useMemo(
    () => (readHere ? (data ?? null) : withoutAccountUsage(data ?? null)),
    [readHere, data]
  )
  const claude = snapshot?.claude.accounts
  const codex = snapshot?.codex.accounts
  const orderedAccounts = useMemo(
    () => ({
      claude: normalizeProviderAccountOrder(claude ?? [], order?.claude),
      codex: normalizeProviderAccountOrder(codex ?? [], order?.codex)
    }),
    [claude, codex, order]
  )

  const error =
    failure && (lastConnectedAt === null || failure.at >= lastConnectedAt) ? failure.message : null

  return {
    snapshot,
    orderedAccounts,
    live,
    readAt: data != null ? dataUpdatedAt : null,
    error,
    refresh: refreshAll,
    refreshOrder,
    /** A one-shot read is out. */
    isReading: useCallback(() => reading.current, []),
    acceptSnapshot,
    /** Switching state and order writability from this connection's settings read; null until it answers. */
    orderState: orderState ?? null
  }
}
