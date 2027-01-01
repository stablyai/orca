import { KeyRound } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useRetryRefusedPairing } from '../../transport/connection/host-client-hooks'
import { MobileStateView } from '../feedback/MobileStateView'

/** The computer refused this phone's pairing: nothing loads until it pairs again. */
export function MobilePairingRefusedState({
  hostId,
  bottomInset
}: {
  hostId: string
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const retry = useRetryRefusedPairing(hostId)
  return (
    <MobileStateView
      icon={KeyRound}
      title={t('worktree.hostWorkspaceListStates.pairingRefused', 'Pairing was refused')}
      message={t(
        'worktree.hostWorkspaceListStates.pairAgain',
        'Pair again from Orca on your computer.'
      )}
      action={{
        label: t('components.authFailedBannerActions.repair', 'Re-pair'),
        onPress: () => router.push('/pair-scan')
      }}
      secondaryAction={retry ? { label: t('common.retry', 'Retry'), onPress: retry } : null}
      bottomInset={bottomInset}
    />
  )
}
