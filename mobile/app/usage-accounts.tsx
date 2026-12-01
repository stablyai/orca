import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { useOpenMobileAccounts } from '../src/accounts/use-open-mobile-accounts'
import { MobileUsageAccountsScreen } from '../src/home/usage-accounts/MobileUsageAccountsScreen'
import { UsageAccountsPage } from '../src/home/usage-accounts/UsageAccountsPage'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { firstParam } from '../src/navigation/route-param-reader'

/** The Usage tab's "Show all": one desktop's logins for one provider. */
export default function NativeUsageAccountsRoute() {
  const router = useRouter()
  const t = useMobileTranslation()
  const openAccounts = useOpenMobileAccounts()
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    provider?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const providerParam = firstParam(params.provider)
  const provider = providerParam === 'claude' || providerParam === 'codex' ? providerParam : null
  // Read once: a page opened from a link has nothing under it, so Back goes Home instead.
  const [openedAlone] = useState(() => !router.canGoBack())
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'))

  if (!hostId || !provider) {
    return (
      <UsageAccountsPage
        title={t('home.tabs.usage', 'Usage')}
        cards={null}
        updatedAt={null}
        now={0}
        reducedMotion
        emptyMessage={t(
          'home.usage.listUnavailable',
          'This list isn’t available. Go back to Usage.'
        )}
        onBack={back}
        onOpenAccounts={back}
      />
    )
  }
  return (
    // Keyed, so another desktop or provider starts with its own search and sort.
    <MobileUsageAccountsScreen
      key={`${hostId}:${provider}`}
      hostId={hostId}
      provider={provider}
      ownsStream={openedAlone}
      onBack={back}
      onOpenAccounts={() => openAccounts(hostId)}
    />
  )
}
