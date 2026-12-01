import { useLocalSearchParams, useRouter } from 'expo-router'
import { useOpenMobileAccounts } from '../src/accounts/use-open-mobile-accounts'
import { MobileUsageAccountsScreen } from '../src/home/usage-accounts/MobileUsageAccountsScreen'
import { firstParam } from '../src/navigation/route-param-reader'

/** The Usage tab's "Show all": one desktop's logins for one provider. */
export default function NativeUsageAccountsRoute() {
  const router = useRouter()
  const openAccounts = useOpenMobileAccounts()
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    provider?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const provider = firstParam(params.provider) === 'codex' ? 'codex' : 'claude'
  return (
    <MobileUsageAccountsScreen
      hostId={hostId}
      provider={provider}
      onBack={() => router.back()}
      onOpenAccounts={() => openAccounts(hostId)}
    />
  )
}
