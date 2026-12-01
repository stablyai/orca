import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { accountsSnapshotOptions } from '../../accounts/accounts-snapshot-stream'
import type { ProviderKey } from '../../accounts/usage/usage-selectors'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { useLastConnectedAt } from '../../transport/connection/client-context-connection-metrics'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { selectHomeUsageSections } from '../tabs/home-usage-cards'
import { USAGE_PROVIDER_TITLES } from '../tabs/home-usage-rows'
import { UsageAccountsPage } from './UsageAccountsPage'

/**
 * One desktop's logins for one provider, read from the accounts snapshot Home's stream already keeps; nothing
 * new is asked of the desktop. Like the tab, usage shows only from a read on the current connection.
 */
export function MobileUsageAccountsScreen(props: {
  hostId: string
  provider: ProviderKey
  onBack: () => void
  onOpenAccounts: () => void
}) {
  const t = useMobileTranslation()
  const reducedMotion = useReducedMotionEnabled() === true
  const { state } = useHostClient(props.hostId)
  const lastConnectedAt = useLastConnectedAt(props.hostId)
  const { data, dataUpdatedAt } = useQuery(accountsSnapshotOptions(props.hostId))
  const desktop = useHostDisplay(useHostProfile(props.hostId)).title
  const connected = state === 'connected'
  const now = useNow(60_000, connected)
  const live =
    connected && data != null && lastConnectedAt != null && dataUpdatedAt >= lastConnectedAt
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
