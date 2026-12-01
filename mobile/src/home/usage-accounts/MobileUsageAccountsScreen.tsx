import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import {
  accountsSnapshotKey,
  accountsSnapshotOptions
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
import { readAccountsOnce, readShouldLand } from './usage-accounts-read'

/**
 * One desktop's logins for one provider, from the accounts snapshot Home's stream keeps. With nothing live on
 * this connection (opened from a link, or Home's stream failed) it reads accounts.list once instead of opening a
 * second stream. Like the tab, usage shows only from a read on the current connection.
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

  const { hostId } = props
  // A snapshot restored from storage has its usage stripped; it must not read as this connection's.
  const live =
    connected &&
    data != null &&
    !holdsRestoredHostQueryData(queryClient, hashKey(accountsSnapshotKey(hostId))) &&
    lastConnectedAt != null &&
    dataUpdatedAt >= lastConnectedAt
  // When this connection's read failed, dated by its send; a reconnect makes it stale.
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const readFailed = failedAt != null && lastConnectedAt != null && failedAt >= lastConnectedAt

  // Why: a second accounts.subscribe would make the desktop check usage again, so one read fills the gap and
  // Home's stream (when there is one) keeps it current. Reruns per connection (a relay cutover keeps the time but
  // bumps the generation), whenever live data is lost, and when an unreadable snapshot replaces a good one.
  const needsRead = connected && !live
  const generation = client?.getGeneration?.()
  const unreadable = data === null
  useEffect(() => {
    if (!needsRead || !client) {
      return
    }
    let stale = false
    // A read the connection moved under is retried on the new one; twice covers a cutover during a reconnect.
    const read = async (retries: number): Promise<void> => {
      const outcome = await readAccountsOnce(client)
      if (stale) {
        return
      }
      if (outcome.kind === 'superseded') {
        return retries > 0 ? read(retries - 1) : undefined
      }
      if (outcome.kind === 'failed') {
        setFailedAt(outcome.sentAt)
        return
      }
      // Anything it doesn't replace is a valid snapshot written on this connection after it was sent.
      const key = accountsSnapshotKey(hostId)
      const cached = queryClient.getQueryState(key)
      const lands = readShouldLand(outcome.sentAt, {
        data: cached?.data,
        dataUpdatedAt: cached?.dataUpdatedAt ?? 0,
        restored: holdsRestoredHostQueryData(queryClient, hashKey(key))
      })
      if (lands) {
        queryClient.setQueryData(key, outcome.snapshot, {
          updatedAt: Math.max(Date.now(), outcome.sentAt)
        })
      }
    }
    void read(2)
    return () => {
      stale = true
    }
  }, [client, generation, hostId, lastConnectedAt, needsRead, queryClient, unreadable])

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
          : !live && readFailed
            ? t('home.usage.readFailed', 'Couldn’t load accounts.')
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
