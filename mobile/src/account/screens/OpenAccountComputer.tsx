import { useIsFocused, useRouter } from 'expo-router'
import { ChevronLeft, CircleAlert, WifiOff } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { backOrHome } from '../../host-route-exit'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useRefreshHostClient } from '../../transport/connection/host-client-hooks'
import type { OpenRefusal } from '../computers/computers-service'
import { accountOn, usePhoneAccountState } from '../phone-account'
import { phoneComputers } from '../computers/phone-computers'
import {
  useAccountComputersRefresh,
  usePhoneComputersState,
  useSignInKey
} from '../computers/use-account-computers'
import { AccountUnreachable } from './AccountUnreachable'
import { useLeaveForHome } from './use-leave-for-home'

const listed = (publicKey: string) =>
  phoneComputers.getState().list?.computers.find((one) => one.publicKey === publicKey)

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
  const { list } = usePhoneComputersState()
  const computer = list?.computers.find((one) => one.publicKey === publicKey)
  // It may leave the list while the screen still speaks of it.
  const [named, setNamed] = useState(computer)
  if (computer && computer !== named) {
    setNamed(computer)
  }
  const [attempt, setAttempt] = useState(0)
  const [refusal, setRefusal] = useState<OpenRefusal | null>(null)
  const focused = useIsFocused()
  const signInKey = useSignInKey()
  const forbidden = computer?.unavailable === 'company_rule'
  // Not known yet at a cold start.
  const [openedBy, setOpenedBy] = useState(signInKey)
  if (!openedBy && signInKey) {
    setOpenedBy(signInKey)
  }
  const account = usePhoneAccountState()
  // Also when it can't be told: nothing here would go on by itself.
  const signedOut =
    signInKey === null || (!signInKey && account !== 'unknown' && !accountOn(account)?.account)
  const leaving = signedOut || (!!openedBy && !!signInKey && signInKey !== openedBy)
  useLeaveForHome(leaving)
  // Often, as it is what tells that the computer went off or came back.
  useAccountComputersRefresh(focused, true)

  useEffect(() => {
    if (!focused || !signInKey || leaving || forbidden) {
      return undefined
    }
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
      const { problem } = phoneComputers.getState()
      const end = target
        ? await phoneComputers.open(target, stop.signal, renew)
        : { status: problem === 'unreachable' ? ('unreachable' as const) : ('failed' as const) }
      if (stop.signal.aborted) {
        return
      }
      if (end.status === 'opened') {
        refreshHostClient(end.hostId)
        onOpened(end.hostId)
      } else {
        setRefusal(end.status)
      }
    }
    void open()
    return () => {
      stop.abort()
      setRefusal(null)
    }
  }, [
    attempt,
    focused,
    forbidden,
    leaving,
    onOpened,
    publicKey,
    refreshHostClient,
    renew,
    signInKey
  ])

  const name = named?.publicKey === publicKey && !leaving ? named.name : undefined
  const retry = () => setAttempt((last) => last + 1)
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
            onPress={() => backOrHome(router)}
          />
        }
      />
      {forbidden || refusal === 'company-rule' ? (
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
          onRetry={retry}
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
