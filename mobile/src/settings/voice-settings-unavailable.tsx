import { ActivityIndicator, View } from 'react-native'
import { Plus, RefreshCw } from 'lucide-react-native'
import { MobileStateDetails } from '../components/feedback/MobileStateView'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { SettingsEmptyRow, SettingsNote, SettingsSection } from './settings-screen-frame'

/** In place of the dictation rows when no paired computer answers, or none is paired. */
export function VoiceComputersUnreachable({
  computers,
  onReconnect,
  onPair
}: {
  computers: readonly { id: string; name: string }[]
  onReconnect: () => void
  onPair: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const paired = computers.length > 0
  const ActionIcon = paired ? RefreshCw : Plus
  return (
    <SettingsSection first separatorInset={LIST_LEADING_INSET}>
      {paired ? (
        computers.map(({ id, name }) => (
          <ListRow key={id} title={name} value={t('app.terminalSettings.offline', 'Offline')} />
        ))
      ) : (
        <SettingsEmptyRow key="empty">
          {t('app.terminalSettings.noComputers', 'No computers paired yet.')}
        </SettingsEmptyRow>
      )}
      <ListRow
        key="action"
        title={
          paired
            ? t('hostScreen.hostListActionSheetActions.reconnect', 'Reconnect')
            : t('home.computers.pairComputer', 'Pair a computer')
        }
        accent
        leading={<ActionIcon size={18} color={colors.accentBlue} />}
        onPress={paired ? onReconnect : onPair}
      />
    </SettingsSection>
  )
}

/** In place of the dictation rows when the computer answered but could not say what they are. */
export function VoiceSettingsReadFailure({
  failure,
  retrying,
  onRetry
}: {
  failure: { message: string; details?: string | null }
  retrying: boolean
  onRetry: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <SettingsSection
      first
      footer={
        <>
          <SettingsNote error>{failure.message}</SettingsNote>
          {failure.details ? (
            <View style={{ alignItems: 'flex-start', paddingHorizontal: LIST_ROW_PADDING }}>
              <MobileStateDetails details={failure.details} />
            </View>
          ) : null}
        </>
      }
    >
      <ListRow
        key="retry"
        title={t('settings.voiceSettingsScreen.loadFailed', 'Failed to load voice settings')}
        wrapTitle
        value={retrying ? undefined : t('common.retry', 'Retry')}
        accessory={
          retrying ? <ActivityIndicator size="small" color={colors.textSecondary} /> : undefined
        }
        busy={retrying}
        onPress={onRetry}
      />
    </SettingsSection>
  )
}
