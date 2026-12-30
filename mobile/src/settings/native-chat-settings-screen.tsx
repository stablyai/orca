import { useRouteHandoff } from '../navigation/route-handoff'
import { useState } from 'react'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { ListRow } from '../components/list/ListGroup'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  resetNativeChatTextSettings,
  updateNativeChatTextSettings,
  useNativeChatTextSettingsSnapshot,
  type NativeChatFont
} from '../session/native-chat/preferences/native-chat-text-settings'
import {
  setChatHardwareEnterToSend,
  useChatHardwareEnterToSend
} from '../session/native-chat/preferences/mobile-chat-keyboard-settings'
import {
  nativeChatLineSpacingSegments,
  NativeChatTextSizeSlider,
  nativeChatTextSizeLabel,
  StackedRow
} from './native-chat-text-controls'
import { SettingsScreen, SettingsSection, settingsScreenStylesSheet } from './settings-screen-frame'
import { useThemedStyles } from '../theme/themed-styles'

const IOS = Platform.OS === 'ios'

function fontOptions(t: Translate): PickerOption<NativeChatFont>[] {
  return [
    {
      value: 'system',
      label: t('settings.nativeChatText.fontSystem', 'System'),
      subtitle: IOS ? 'SF Pro' : 'Roboto'
    },
    {
      value: 'serif',
      label: t('settings.nativeChatText.fontSerif', 'Serif'),
      subtitle: IOS ? 'New York' : 'Noto Serif'
    },
    {
      value: 'mono',
      label: t('settings.nativeChatText.fontMono', 'Monospace'),
      subtitle: t('settings.nativeChatText.fontMonoSubtitle', 'Same as code')
    }
  ]
}

export default function NativeChatSettingsScreen({ onBack }: { onBack?: () => void }) {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const { settings, stored } = useNativeChatTextSettingsSnapshot()
  const [fontPickerOpen, setFontPickerOpen] = useState(false)
  const [draggedSize, setDraggedSize] = useState<number | null>(null)
  const size = draggedSize ?? settings.size
  const fonts = fontOptions(t)

  const enterToSend = useChatHardwareEnterToSend()
  const enterLabel = t(
    'settings.nativeChatSettingsScreen.hardwareEnterToSend',
    'Enter to send (hardware keyboard)'
  )
  // The slider's gesture needs a root here, as Terminal settings has.
  return (
    <GestureHandlerRootView style={settingsScreenStyles.container}>
      <SettingsScreen
        title={t('settings.menuItems.chat', 'Chat')}
        onBack={onBack ?? (() => router.back())}
        overlays={
          <PickerModal<NativeChatFont>
            visible={fontPickerOpen}
            title={t('settings.nativeChatText.fontPickerTitle', 'Chat font')}
            options={fonts}
            selected={settings.font}
            onSelect={(font) => void updateNativeChatTextSettings({ font })}
            onClose={() => setFontPickerOpen(false)}
          />
        }
      >
        <SettingsSection
          first
          title={t('settings.nativeChatText.heading', 'Text')}
          footer={t('settings.nativeChatText.footer', 'Pinch to resize text in chat.')}
        >
          <StackedRow
            key="size"
            title={t('settings.nativeChatText.size', 'Text size')}
            value={nativeChatTextSizeLabel(size, t)}
          >
            <NativeChatTextSizeSlider
              size={size}
              onValueChange={setDraggedSize}
              onSlidingComplete={(next) => {
                setDraggedSize(null)
                if (next !== settings.size) {
                  void updateNativeChatTextSettings({ size: next })
                }
              }}
            />
          </StackedRow>
          <ListRow
            key="font"
            title={t('settings.nativeChatText.font', 'Font')}
            value={fonts.find((option) => option.value === settings.font)?.label}
            picker
            onPress={() => setFontPickerOpen(true)}
            testID="chat-text-font"
          />
          <StackedRow
            key="spacing"
            title={t('settings.nativeChatText.lineSpacing', 'Line spacing')}
          >
            <MobileSegmentedControl
              segments={nativeChatLineSpacingSegments(t)}
              selected={settings.lineSpacing}
              onSelect={(lineSpacing) => void updateNativeChatTextSettings({ lineSpacing })}
              fill
              testIDPrefix="chat-text-spacing-"
            />
          </StackedRow>
        </SettingsSection>

        <SettingsSection
          title={t('settings.nativeChatSettingsScreen.composerHeading', 'Composer')}
          footer={t(
            'settings.nativeChatSettingsScreen.hardwareEnterDescription',
            'Return sends a chat message; Shift+Return adds a new line. The on-screen keyboard always adds a new line. Terminal keys are unchanged.'
          )}
        >
          <ListRow
            key="hardwareEnter"
            title={enterLabel}
            accessory={
              <MobileSwitch
                accessibilityLabel={enterLabel}
                value={enterToSend}
                onValueChange={(next) => void setChatHardwareEnterToSend(next)}
              />
            }
          />
        </SettingsSection>
        {stored ? (
          <SettingsSection>
            <ListRow
              key="reset"
              title={t('settings.nativeChatText.reset', 'Reset text settings')}
              onPress={() => void resetNativeChatTextSettings()}
              testID="chat-text-reset"
            />
          </SettingsSection>
        ) : null}
      </SettingsScreen>
    </GestureHandlerRootView>
  )
}
