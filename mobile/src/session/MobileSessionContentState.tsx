import { useEffect, useState } from 'react'
import { CircleAlert, KeyRound, SquareTerminal } from 'lucide-react-native'
import { MobileOfflineState, MobileStateView } from '../components/feedback/MobileStateView'
import { describeLoadError } from '../components/feedback/load-error-description'
import { formatOfflineAsOfTime } from '../components/host-connection/offline-as-of-time'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { ConnectionState } from '../transport/connection/connection-state'
import { useLastSessionTabsAt } from './tabs/mobile-session-last-tabs'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useDesktopLinkPairingCopy } from '../components/host-connection/desktop-link-pairing-copy'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'

// Tab hydration retries on its own; past this a person needs to know it stalled and how to nudge it.
const TABS_STALL_MS = 12_000

/** The session body before it has a tab to show: connecting, refused, offline, loading, stalled or empty. */
export function MobileSessionContentState({
  connState,
  hostName,
  lastTabs,
  loading,
  creating,
  createError,
  onReconnect,
  onRetryTabs,
  onNewTab
}: {
  connState: ConnectionState
  hostName: string | null
  /** The workspace whose remembered strip is drawn above this body, if any. */
  lastTabs: { hostId: string; worktreeId: string } | null
  loading: boolean
  creating: boolean
  createError: string
  onReconnect: (() => void) | null
  onRetryTabs: () => void
  /** Opens the New tab sheet; the top bar has no + of its own. */
  onNewTab: () => void
}) {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  // A phone paired with a desktop link is shown no chats, so an empty workspace may still hold some.
  const chatsHidden = useOptionalHostProtocolGates()?.agentSessionsHidden === true
  const chatsHiddenCopy = useDesktopLinkPairingCopy()
  const [stalled, setStalled] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setStalled(false)
    if (!loading) {
      return
    }
    const timer = setTimeout(() => setStalled(true), TABS_STALL_MS)
    return () => clearTimeout(timer)
  }, [loading, attempt])

  if (connState === 'disconnected' || connState === 'reconnecting') {
    return lastTabs ? (
      <OfflineUnderLastTabs hostName={hostName} lastTabs={lastTabs} onReconnect={onReconnect} />
    ) : (
      <MobileOfflineState hostName={hostName} onReconnect={onReconnect} />
    )
  }
  if (connState === 'auth-failed') {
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
      />
    )
  }
  if (connState !== 'connected') {
    return (
      <MobileStateView
        loading
        title={
          hostName
            ? t('session.contentState.connectingTo', 'Connecting to {{host}}…', { host: hostName })
            : t('session.contentState.connecting', 'Connecting…')
        }
      />
    )
  }
  if (loading && stalled) {
    return (
      <MobileStateView
        icon={CircleAlert}
        title={t('session.contentState.tabsStalled', 'Tabs are taking longer than expected')}
        action={{
          label: t('common.retry', 'Retry'),
          onPress: () => {
            setAttempt(attempt + 1)
            onRetryTabs()
          }
        }}
      />
    )
  }
  if (loading) {
    return <MobileStateView loading title={t('session.presentation.loadingTabs', 'Loading tabs')} />
  }
  if (creating) {
    return <MobileStateView loading title={t('session.activeContent.creatingTab', 'Creating...')} />
  }
  const createFailure = createError ? describeLoadError(createError, t) : null
  const newTab = {
    label: t('session.sheets.newTab', 'New tab'),
    onPress: onNewTab
  }
  // Terminals still work over a desktop link, so New tab stays beside Pair again.
  return chatsHidden ? (
    <MobileStateView
      icon={CircleAlert}
      title={chatsHiddenCopy.title}
      message={createFailure?.message ?? chatsHiddenCopy.message}
      details={createFailure?.details}
      action={newTab}
      secondaryAction={{ label: chatsHiddenCopy.repair, onPress: () => router.push('/pair-scan') }}
    />
  ) : (
    <MobileStateView
      icon={SquareTerminal}
      title={t('session.activeContent.noTabs', 'No tabs open')}
      message={
        createFailure?.message ??
        t('session.activeContent.noTabsStart', 'Start an agent or a terminal.')
      }
      details={createFailure?.details}
      action={newTab}
    />
  )
}

// The strip above is the last one the host accepted; the body says once when that was.
function OfflineUnderLastTabs({
  hostName,
  lastTabs,
  onReconnect
}: {
  hostName: string | null
  lastTabs: { hostId: string; worktreeId: string }
  onReconnect: (() => void) | null
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const asOf = useLastSessionTabsAt(lastTabs.hostId, lastTabs.worktreeId)
  return (
    <MobileOfflineState
      hostName={hostName}
      message={
        asOf === null
          ? undefined
          : t('session.contentState.tabsAsOf', 'Tabs as of {{time}}', {
              time: formatOfflineAsOfTime(asOf, t, locale)
            })
      }
      onReconnect={onReconnect}
    />
  )
}
