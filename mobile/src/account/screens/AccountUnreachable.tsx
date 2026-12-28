import { WifiOff } from 'lucide-react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** Orca's service did not answer, so what the account has is not known. */
export function AccountUnreachable({ onRetry }: { onRetry: () => void }) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={WifiOff}
      title={t('account.computers.unreachable', 'Can’t reach Orca')}
      message={t('account.computers.unreachableDetail', 'Check your internet connection.')}
      action={{ label: t('account.computers.tryAgain', 'Try again'), onPress: onRetry }}
    />
  )
}
