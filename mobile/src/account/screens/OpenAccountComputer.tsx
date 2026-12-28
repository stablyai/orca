import { useRouter } from 'expo-router'
import { ChevronLeft, CircleAlert, WifiOff } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { leaveHostRoute } from '../../host-route-exit'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useRefreshHostClient } from '../../transport/connection/host-client-hooks'
import type { OpenRefusal } from '../computers/computers-service'
import { phoneComputers } from '../computers/phone-computers'
import {
  useAccountComputersRefresh,
  usePhoneComputersState
} from '../computers/use-account-computers'
import { AccountUnreachable } from './AccountUnreachable'

const listed = (publicKey: string) =>
  phoneComputers.getState().computers.find((one) => one.publicKey === publicKey)

/** Pairs this phone with a computer of the account, waiting for one that is off. */
export function OpenAccountComputer({
  publicKey,
  renew,
  onOpened
}: {
  publicKey: string
  /** The phone has it already, but no longer gets in. */
  renew: boolean
  onOpened: (hostId: string) => void
}) {
  const t = useMobileTranslation()
  const router = useRouter()
  const styles = useThemedStyles(stylesSheet)
  const refreshHostClient = useRefreshHostClient()
  const computer = usePhoneComputersState().computers.find((one) => one.publicKey === publicKey)
  const [attempt, setAttempt] = useState(0)
  const [refusal, setRefusal] = useState<OpenRefusal | null>(null)
  // Often, as it is what tells that the computer went off or came back.
  useAccountComputersRefresh(true, true)

  useEffect(() => {
    const stop = new AbortController()
    const open = async () => {
      if (!listed(publicKey)) {
        await phoneComputers.refresh()
      }
      // `open` ends any other opening, so one that was left must not get there.
      if (stop.signal.aborted) {
        return
      }
      const target = listed(publicKey)
      const end = target
        ? await phoneComputers.open(target, stop.signal, renew)
        : {
            status:
              phoneComputers.getState().list === 'unreachable'
                ? ('unreachable' as const)
                : ('failed' as const)
          }
      if (stop.signal.aborted) {
        return
      }
      if (end.status === 'opened') {
        refreshHostClient(end.hostId)
        onOpened(end.hostId)
      } else if (end.status === 'signed-out') {
        leaveHostRoute(router)
      } else {
        setRefusal(end.status)
      }
    }
    void open()
    return () => stop.abort()
  }, [attempt, onOpened, publicKey, refreshHostClient, renew, router])

  const name = computer?.name
  const retry = () => {
    setRefusal(null)
    setAttempt((last) => last + 1)
  }
  const reconnect = { label: t('common.offline.reconnect', 'Reconnect'), onPress: retry }
  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <NavBar
        grouped
        title={name}
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={() => leaveHostRoute(router)}
          />
        }
      />
      {refusal === 'company-rule' || computer?.unavailable === 'company_rule' ? (
        <MobileStateView
          icon={CircleAlert}
          title={t('account.computers.companyRule', 'Can’t open {{name}}', { name })}
          message={t(
            'account.computers.companyRuleDetail',
            'Your company doesn’t allow opening it from a phone.'
          )}
        />
      ) : refusal === 'unreachable' ? (
        <AccountUnreachable onRetry={retry} />
      ) : refusal ? (
        <MobileStateView
          icon={WifiOff}
          title={t('connection.connectionHealth.connectFailed', "Can't connect")}
          message={t(
            'worktree.hostWorkspaceListStates.checkHost',
            'Check that your computer is awake and Orca is running'
          )}
          action={reconnect}
        />
      ) : computer?.online === false ? (
        <MobileStateView
          icon={WifiOff}
          title={t('worktree.hostWorkspaceListStates.computerOffline', 'This computer is offline')}
          message={t(
            'connection.connectionHealth.hostOfflineDetail',
            "Check it's awake, Orca is running, and you're signed in"
          )}
          action={reconnect}
        />
      ) : (
        <MobileStateView
          loading
          title={
            name
              ? t('accounts.screen.connectingTo', 'Connecting to {{name}}…', { name })
              : t('common.loading', 'Loading…')
          }
        />
      )}
    </SafeAreaView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: { flex: 1, backgroundColor: colors.groupedPage }
}))
