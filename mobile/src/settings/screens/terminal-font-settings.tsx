import { useState } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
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
  ImportedTerminalFontPicker,
  ImportedTerminalFontSection,
  useImportedTerminalFontSetting
} from '../../terminal/preferences/settings/ImportedTerminalFontSettings'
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
  const importedFont = useImportedTerminalFontSetting()
  const [fontFilePickerOpen, setFontFilePickerOpen] = useState(false)
  const window = useWindowDimensions()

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
            <ImportedTerminalFontPicker
              visible={fontFilePickerOpen}
              setting={importedFont}
              onClose={() => setFontFilePickerOpen(false)}
            />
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
        <ImportedTerminalFontSection
          setting={importedFont}
          onOpenPicker={() => setFontFilePickerOpen(true)}
        />
        <SettingsSection>
          <ListRow
            key="reset"
            title={t('app.terminalSettings.resetFont', 'Reset font settings')}
            onPress={() => {
              fontSettings.reset()
              importedFont.clear()
            }}
          />
        </SettingsSection>
      </SettingsScreen>
    </GestureHandlerRootView>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  preview: { marginBottom: spacing.lg }
}))
