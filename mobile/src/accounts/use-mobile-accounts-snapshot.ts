import type { CodexAutomaticResetKind } from '../../../src/shared/agent-accounts/codex/codex-automatic-reset-policy'
import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { normalizeProviderAccountOrder } from '../../../src/shared/agent-accounts/provider-account-order'
import { AccountsSnapshotError, decodeAccountsSnapshot } from './accounts-snapshot'
import type { AccountsSnapshot } from './accounts-snapshot'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { holdsRestoredHostQueryData } from '../query/host-query-persistence'
import { useHostQuery } from '../query/host-query'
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

/**
 * One host's accounts: the last stored snapshot at once, then the desktop's stream, or `accounts.list` when the
 * stream fails. Usage shows only from a read on the current connection; anything older shows accounts alone.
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
  const order =
    connState === 'connected' && lastConnectedAt !== null && orderReadAt >= lastConnectedAt
      ? savedOrder
      : undefined
  // Dated by when its read was sent, so a failure from an earlier connection doesn't outlive it.
  const [failure, setFailure] = useState<{ message: string; at: number } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // Data this screen didn't read itself, such as a previous visit's in the same document, can't vouch for usage.
  const [mountedAt] = useState(Date.now)

  const acceptSnapshot = useCallback(
    (nextSnapshot: AccountsSnapshot) => {
      queryClient.setQueryData(accountsSnapshotKey(hostId), nextSnapshot)
      setFailure(null)
    },
    [hostId, queryClient]
  )
  const acceptCodexAutoResetSetting = useCallback(
    (
      accountId: string,
      accountRevision: number,
      enabled: boolean,
      policy: CodexAutomaticResetKind = 'expiry'
    ) => {
      const field = policy === 'expiry' ? 'autoUseExpiringReset' : 'autoUseResetOnLowQuota'
      const statusField = policy === 'expiry' ? 'expiringResetStatus' : 'lowQuotaResetStatus'
      const key = accountsSnapshotKey(hostId)
      const state = queryClient.getQueryState(key)
      queryClient.setQueryData<AccountsSnapshot | null>(
        key,
        (current) =>
          current && {
            ...current,
            codex: {
              ...current.codex,
              accounts: current.codex.accounts.map((account) =>
                account.id === accountId &&
                account.updatedAt === accountRevision &&
                account[field] !== enabled
                  ? { ...account, [field]: enabled, [statusField]: undefined }
                  : account
              )
            }
          },
        { updatedAt: state?.dataUpdatedAt }
      )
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
    setRefreshing(true)
    const sentAt = Date.now()
    // A reply sent before a reconnect speaks for the old connection; the new one's stream answers instead.
    const reconnectedSince = () => (client.getLastConnectedAt() ?? 0) > sentAt
    try {
      const res = await client.sendRequest('accounts.list')
      if (reconnectedSince()) {
        return
      }
      if (res.ok) {
        acceptSnapshot(decodeAccountsSnapshot(res.result))
      } else {
        setFailure({ message: res.error.message, at: sentAt })
      }
    } catch (e) {
      if (reconnectedSince()) {
        return
      }
      if (e instanceof AccountsSnapshotError) {
        rejectInvalidSnapshot(sentAt)
      } else {
        setFailure({ message: e instanceof Error ? e.message : String(e), at: sentAt })
      }
    } finally {
      setRefreshing(false)
    }
  }, [acceptSnapshot, client, rejectInvalidSnapshot])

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

  // Only this screen's own read on the current connection shows usage. A stored snapshot never does, whatever its
  // date: native Home writes it from its own stream, possibly after this connect or on a clock since set back.
  const live =
    data != null &&
    !holdsRestoredHostQueryData(queryClient, hashKey(accountsSnapshotKey(hostId))) &&
    connState === 'connected' &&
    lastConnectedAt !== null &&
    dataUpdatedAt >= Math.max(lastConnectedAt, mountedAt)
  const snapshot = useMemo(
    () => (live ? (data ?? null) : withoutAccountUsage(data ?? null)),
    [live, data]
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
    refreshing,
    refresh: refreshAll,
    acceptSnapshot,
    acceptCodexAutoResetSetting
  }
}
