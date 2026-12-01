import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import {
  accountsSnapshotKey,
  accountsSnapshotOptions,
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
 * One desktop's logins for one provider, read from the accounts snapshot Home's stream keeps; nothing new is
 * asked of the desktop. Like the tab, usage shows only from a read on the current connection.
 */
export function MobileUsageAccountsScreen(props: {
  hostId: string
  provider: ProviderKey
  /** Opened with no Home underneath (a link), so no one else streams this desktop's accounts. */
  ownsStream: boolean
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

  // Why: Home keeps one accounts stream per connection; a second would make the desktop check usage again.
  // Only a page with no Home under it opens its own.
  const { hostId, ownsStream } = props
  useEffect(() => {
    if (!ownsStream || !client || !connected) {
      return
    }
    return subscribeAccountsSnapshots(client, {
      onSnapshot: (snapshot) => queryClient.setQueryData(accountsSnapshotKey(hostId), snapshot),
      onInvalidSnapshot: () => queryClient.setQueryData(accountsSnapshotKey(hostId), null),
      onStreamError: () => {}
    })
  }, [client, connected, hostId, ownsStream, queryClient])

  // A snapshot restored from storage has its usage stripped; it must not read as this connection's.
  const live =
    connected &&
    data != null &&
    !holdsRestoredHostQueryData(queryClient, hashKey(accountsSnapshotKey(hostId))) &&
    lastConnectedAt != null &&
    dataUpdatedAt >= lastConnectedAt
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
