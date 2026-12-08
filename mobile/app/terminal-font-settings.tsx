import { useState } from 'react'
import { useWindowDimensions } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useRouter } from 'expo-router'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { ListRow } from '../src/ui/components/ListRow'
import { useTerminalFontSettings } from '../src/terminal/preferences/use-terminal-font-settings'
import {
  TerminalFontPicker,
  TerminalFontSection
} from '../src/terminal/preferences/settings/TerminalFontSettings'
import { TerminalFontPreview } from '../src/terminal/preferences/settings/TerminalFontPreview'
import { SettingsScreen, SettingsSection } from '../src/settings/settings-screen-frame'

// Gesture Handler's root takes no className; it only has to fill the screen.
const GESTURE_ROOT_STYLE = { flex: 1 }

export default function TerminalFontSettingsScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const fontSettings = useTerminalFontSettings()
  const [fontPickerOpen, setFontPickerOpen] = useState(false)
  const window = useWindowDimensions()

  // The slider's gesture needs a root here, as Chat settings has.
  return (
    <GestureHandlerRootView style={GESTURE_ROOT_STYLE}>
      <SettingsScreen
        title={t('app.terminalSettings.fontAndSize', 'Font and size')}
        onBack={() => router.back()}
        overlays={
          <TerminalFontPicker
            visible={fontPickerOpen}
            settings={fontSettings}
            onClose={() => setFontPickerOpen(false)}
          />
        }
      >
        <TerminalFontPreview
          textScale={fontSettings.textScale}
          fontStyle={fontSettings.fontStyle}
          columnsWidth={window.width}
          height={180}
        />
        <TerminalFontSection
          settings={fontSettings}
          onOpenFontPicker={() => setFontPickerOpen(true)}
        />
        <SettingsSection>
          <ListRow
            key="reset"
            title={t('app.terminalSettings.resetFont', 'Reset font settings')}
            onPress={fontSettings.reset}
          />
        </SettingsSection>
      </SettingsScreen>
    </GestureHandlerRootView>
  )
}
