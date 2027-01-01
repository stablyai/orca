import { useRef, useState } from 'react'
import { View, Text, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, Copy, Ellipsis, Send } from 'lucide-react-native'
import { spacing } from '../theme/mobile-theme'
import { useThemedStyles } from '../theme/themed-styles'
import { TransientToast } from '../components/feedback/TransientToast'
import type { TransientToastAction } from '../components/feedback/toast-content'
import { ConnectionLog } from '../components/host-connection/ConnectionLog'
import { ListRow } from '../components/list/ListGroup'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { NavBarTitleButton } from '../components/nav-bar/NavBar'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import { PickerModal } from '../components/sheets/PickerModal'
import { connectionDiagnosticsScreenStylesSheet } from './connection-diagnostics-screen-styles'
import type { ConnectionLogEntry } from './connection/connection-log-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { ConnectionDiagnosis } from './connection-diagnostics-analysis'
import type { DiagnosticsSubmissionState } from './connection-diagnostics-screen-data'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  SettingsNavBar,
  SettingsSection,
  settingsScreenStylesSheet
} from '../settings/settings-screen-frame'

function stateLabel(t: Translate, state: ConnectionState): string {
  switch (state) {
    case 'connecting':
      return t('diagnostics.connectionDiagnosticsView.status.connecting', 'Connecting')
    case 'handshaking':
      return t(
        'diagnostics.connectionDiagnosticsView.status.handshaking',
        'Securing the connection'
      )
    case 'connected':
      return t('diagnostics.connectionDiagnosticsView.status.connected', 'Connected')
    case 'disconnected':
      return t('diagnostics.connectionDiagnosticsView.status.disconnected', 'Not connected')
    case 'reconnecting':
      return t('diagnostics.connectionDiagnosticsView.status.reconnecting', 'Reconnecting')
    case 'auth-failed':
      return t('diagnostics.connectionDiagnosticsView.status.authFailed', 'Needs pairing again')
  }
}

function sendLabel(t: Translate, state: DiagnosticsSubmissionState | 'idle'): string {
  switch (state) {
    case 'sending':
      return t('diagnostics.connectionDiagnosticsView.sending', 'Sending…')
    case 'sent':
      return t('diagnostics.connectionDiagnosticsView.sent', 'Report sent to Orca')
    case 'idle':
      return t('diagnostics.connectionDiagnosticsView.sendReport', 'Send report to Orca')
  }
}

export function ConnectionDiagnosticsView({
  hosts,
  selectedHostId,
  onSelectHost,
  hasHost,
  hostName,
  state,
  reconnectAttempts,
  copyDiagnostics,
  diagnosis,
  submissionState,
  sendDiagnostics,
  toast,
  entries,
  onBack
}: {
  /** Paired computers; with more than one, the title picks which log shows. */
  hosts?: readonly { id: string; name: string }[]
  selectedHostId?: string | null
  onSelectHost?: (hostId: string) => void
  hasHost: boolean
  hostName: string
  state: ConnectionState
  reconnectAttempts: number
  copyDiagnostics: () => Promise<void>
  diagnosis: ConnectionDiagnosis | null
  submissionState: DiagnosticsSubmissionState | 'idle'
  sendDiagnostics: () => Promise<void>
  toast: { message: string | null; action: TransientToastAction | null }
  entries: readonly ConnectionLogEntry[]
  onBack: () => void
}) {
  const styles = useThemedStyles(connectionDiagnosticsScreenStylesSheet)
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const menuAnchor = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [hostPickerOpen, setHostPickerOpen] = useState(false)
  const title = t('diagnostics.connectionDiagnosticsView.connectionLog', 'Connection log')
  const canPickHost = hosts !== undefined && hosts.length > 1 && onSelectHost !== undefined
  const status =
    reconnectAttempts > 0
      ? t(
          'diagnostics.connectionDiagnosticsView.stateWithAttempt',
          '{{state}} · attempt {{attempts}}',
          { state: stateLabel(t, state), attempts: reconnectAttempts }
        )
      : stateLabel(t, state)
  const canSend = diagnosis?.reportability === 'orca-relay'
  return (
    <View style={[settingsScreenStyles.container, { paddingTop: insets.top }]}>
      <SettingsNavBar
        title={title}
        center={
          canPickHost ? (
            <NavBarTitleButton
              title={title}
              subtitle={hostName}
              accessibilityLabel={t(
                'diagnostics.connectionDiagnosticsView.pickComputer',
                'Connection log for {{name}}, choose computer',
                { name: hostName }
              )}
              onPress={() => setHostPickerOpen(true)}
            />
          ) : undefined
        }
        onBack={onBack}
        trailing={
          // The app's own log copies even before a computer is paired, when it matters most.
          hasHost || entries.length > 0 ? (
            <NavBarButton
              ref={menuAnchor}
              icon={Ellipsis}
              accessibilityLabel={t('diagnostics.connectionDiagnosticsView.more', 'More actions')}
              onPress={() => setMenuOpen(true)}
            />
          ) : undefined
        }
      />

      <View
        style={[
          settingsScreenStyles.scrollContent,
          styles.content,
          { paddingBottom: insets.bottom + spacing.xl }
        ]}
      >
        {hasHost || entries.length > 0 ? (
          <>
            <SettingsSection first>
              <ListRow
                key="status"
                title={
                  !hasHost
                    ? t('diagnostics.connectionDiagnosticsView.noHosts', 'No computers paired yet.')
                    : canPickHost
                      ? status
                      : hostName
                }
                subtitle={hasHost && !canPickHost ? status : undefined}
              />
              {diagnosis ? (
                <ListRow
                  key="diagnosis"
                  title={diagnosis.likelyCause}
                  wrapTitle
                  subtitle={diagnosis.nextStep}
                  subtitleLines={4}
                />
              ) : null}
            </SettingsSection>
            <View style={styles.log}>
              {entries.length > 0 ? (
                <ConnectionLog
                  key={selectedHostId}
                  entries={[...entries]}
                  title={hostName}
                  fillAvailableHeight
                />
              ) : (
                <Text style={styles.emptyText}>
                  {t(
                    'diagnostics.connectionDiagnosticsView.noEvents',
                    'No connection events yet. They appear as the app tries to connect to this computer.'
                  )}
                </Text>
              )}
            </View>
          </>
        ) : (
          <Text style={styles.emptyText}>
            {t('diagnostics.connectionDiagnosticsView.noHosts', 'No computers paired yet.')}
          </Text>
        )}
      </View>

      <PullDownMenu
        visible={menuOpen}
        anchorRef={menuAnchor}
        onClose={() => setMenuOpen(false)}
        groups={[
          [
            {
              id: 'copy',
              label: t('diagnostics.connectionDiagnosticsView.copyReport', 'Copy report'),
              icon: Copy,
              onPress: () => void copyDiagnostics()
            },
            ...(canSend
              ? [
                  {
                    id: 'send',
                    label: sendLabel(t, submissionState),
                    icon: submissionState === 'sent' ? Check : Send,
                    hint: t(
                      'diagnostics.connectionDiagnosticsView.sendHint',
                      'Redacted: never terminal contents or credentials.'
                    ),
                    disabled: submissionState === 'sending' || submissionState === 'sent',
                    onPress: () => void sendDiagnostics()
                  }
                ]
              : [])
          ]
        ]}
      />
      <TransientToast message={toast.message} action={toast.action} bottomInset={insets.bottom} />
      {canPickHost ? (
        <PickerModal
          visible={hostPickerOpen}
          title={title}
          options={hosts.map((host) => ({ value: host.id, label: host.name }))}
          selected={selectedHostId ?? ''}
          onSelect={(id) => onSelectHost(id)}
          onClose={() => setHostPickerOpen(false)}
        />
      ) : null}
    </View>
  )
}
