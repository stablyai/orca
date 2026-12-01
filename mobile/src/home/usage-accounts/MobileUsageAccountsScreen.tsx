import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { decodeAccountsSnapshot } from '../../accounts/accounts-snapshot'
import {
  accountsSnapshotKey,
  accountsSnapshotOptions,
  holdsAccountsStream,
  subscribeAccountsSnapshots
} from '../../accounts/accounts-snapshot-stream'
import type { ProviderKey } from '../../accounts/usage/usage-selectors'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import { useLastConnectedAt } from '../../transport/connection/client-context-connection-metrics'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { selectHomeUsageSections } from '../tabs/home-usage-cards'
import { USAGE_PROVIDER_TITLES } from '../tabs/home-usage-rows'
import { UsageAccountsPage } from './UsageAccountsPage'

/**
 * One desktop's logins for one provider, read from the accounts snapshot Home's stream keeps (the page streams
 * for itself only when no stream is open). Like the tab, usage shows only from a read on the current connection.
 */
export function MobileUsageAccountsScreen(props: {
  hostId: string
  provider: ProviderKey
  onBack: () => void
  onOpenAccounts: () => void
}) {
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const reducedMotion = useReducedMotionEnabled() === true
  const { client, state } = useHostClient(props.hostId)
  const lastConnectedAt = useLastConnectedAt(props.hostId)
  const { data, dataUpdatedAt } = useQuery(accountsSnapshotOptions(props.hostId))
  const desktop = useHostDisplay(useHostProfile(props.hostId)).title
  const connected = state === 'connected'
  const now = useNow(60_000, connected)

  // When the read on this connection failed; a reconnect gets a fresh try.
  const [failedAt, setFailedAt] = useState<number | null>(null)

  // Why: Home keeps one accounts stream per connection, and each subscribe makes the desktop check usage again.
  // Only when none is open (the page was opened from a link, or Home's stream failed) does this page open its own,
  // falling back to one accounts.list read if the desktop can't stream.
  const { hostId } = props
  useEffect(() => {
    if (!client || !connected || holdsAccountsStream(client)) {
      return
    }
    let stale = false
    const fail = () => {
      if (!stale) {
        setFailedAt(Date.now())
      }
    }
    const readOnce = async () => {
      try {
        const res = await client.sendRequest('accounts.list')
        if (stale) {
          return
        }
        if (!res.ok) {
          fail()
          return
        }
        queryClient.setQueryData(accountsSnapshotKey(hostId), decodeAccountsSnapshot(res.result))
      } catch {
        fail()
      }
    }
    const unsubscribe = subscribeAccountsSnapshots(client, {
      onSnapshot: (snapshot) => queryClient.setQueryData(accountsSnapshotKey(hostId), snapshot),
      onInvalidSnapshot: () => queryClient.setQueryData(accountsSnapshotKey(hostId), null),
      onStreamError: () => void readOnce()
    })
    return () => {
      stale = true
      unsubscribe()
    }
  }, [client, connected, hostId, queryClient])

  // A snapshot restored from storage has its usage stripped; it must not read as this connection's.
  const thisConnection =
    connected &&
    !holdsRestoredHostQueryData(queryClient, hashKey(accountsSnapshotKey(hostId))) &&
    lastConnectedAt != null &&
    dataUpdatedAt >= lastConnectedAt
  const live = thisConnection && data != null
  // Null is a snapshot this phone couldn't read; a failed fallback read counts only for this connection.
  const unreadable =
    (thisConnection && data === null) ||
    (failedAt != null && lastConnectedAt != null && failedAt >= lastConnectedAt)
  const section = useMemo(
    () =>
      live && data
        ? (selectHomeUsageSections(data).find((entry) => entry.provider === props.provider) ?? null)
        : null,
    [data, live, props.provider]
  )

  return (
    <UsageAccountsPage
      title={USAGE_PROVIDER_TITLES[props.provider]}
      cards={section?.cards ?? null}
      updatedAt={section?.updatedAt ?? null}
      now={now}
      reducedMotion={reducedMotion}
      emptyMessage={
        !connected
          ? t('home.usage.connectDesktop', 'Connect {{desktop}} to see agent account usage.', {
              desktop
            })
          : unreadable
            ? t(
                'home.usage.readFailed',
                'Couldn’t read this computer’s accounts. Go back and try again.'
              )
            : live && !section
              ? t(
                  'home.usage.addAccountsOnComputer',
                  'Add accounts in Orca on your computer, in Settings → Accounts.'
                )
              : undefined
      }
      onBack={props.onBack}
      onOpenAccounts={props.onOpenAccounts}
    />
  )
}
