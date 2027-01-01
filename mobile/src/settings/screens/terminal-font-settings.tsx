import { useState } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { Presence } from '../../components/motion/AutoHeight'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { ListRow } from '../../components/list/ListGroup'
import { useTerminalFontSettings } from '../../terminal/preferences/use-terminal-font-settings'
import {
  TerminalFontPicker,
  TerminalFontSection
} from '../../terminal/preferences/settings/TerminalFontSettings'
import { TerminalFontPreview } from '../../terminal/preferences/settings/TerminalFontPreview'
import {
  SettingsScreen,
  SettingsSection,
  settingsScreenStylesSheet
} from '../settings-screen-frame'

export default function TerminalFontSettingsScreen() {
  const styles = useThemedStyles(stylesSheet)
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const fontSettings = useTerminalFontSettings()
  const [fontPickerOpen, setFontPickerOpen] = useState(false)
  const window = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const { message, action, showActionToast } = useTransientToast()

  // The slider's gesture needs a root here, as Chat settings has.
  return (
    <GestureHandlerRootView style={settingsScreenStyles.container}>
      <SettingsScreen
        title={t('app.terminalSettings.fontAndSize', 'Font and size')}
        onBack={() => router.back()}
        overlays={
          <>
            <TerminalFontPicker
              visible={fontPickerOpen}
              settings={fontSettings}
              onClose={() => setFontPickerOpen(false)}
            />
            <TransientToast message={message} action={action} bottomInset={insets.bottom} />
          </>
        }
      >
        <View style={styles.preview}>
          <TerminalFontPreview
            textScale={fontSettings.textScale}
            fontStyle={fontSettings.fontStyle}
            columnsWidth={window.width}
            height={180}
          />
        </View>
        <TerminalFontSection
          settings={fontSettings}
          onOpenFontPicker={() => setFontPickerOpen(true)}
        />
        <Presence>
          {fontSettings.isDefault ? null : (
            <SettingsSection>
              <ListRow
                key="reset"
                title={t('app.terminalSettings.resetFont', 'Reset font settings')}
                onPress={() =>
                  showActionToast(t('app.terminalSettings.fontReset', 'Font settings reset'), {
                    label: t('common.undo', 'Undo'),
                    onPress: fontSettings.reset()
                  })
                }
              />
            </SettingsSection>
          )}
        </Presence>
      </SettingsScreen>
    </GestureHandlerRootView>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  preview: { marginBottom: spacing.lg }
}))
