import { useRouteHandoff } from '../navigation/route-handoff'
import { useState } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { Presence } from '../components/motion/AutoHeight'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { hostOs } from '../platform/host-os'
import {
  nativeChatFontFamily,
  resetNativeChatTextSettings,
  updateNativeChatTextSettings,
  useNativeChatTextSettingsSnapshot,
  type NativeChatFont
} from '../session/native-chat/preferences/native-chat-text-settings'
import {
  setNativeChatCollapseCommands,
  useNativeChatCollapseCommands
} from '../session/native-chat/preferences/native-chat-collapse-commands-preference'
import {
  nativeChatLineSpacingSegments,
  NativeChatTextSizeSlider,
  nativeChatTextSizeLabel,
  StackedRow
} from './native-chat-text-controls'
import { NativeChatTextPreview } from './NativeChatTextPreview'
import { SettingsScreen, SettingsSection, settingsScreenStylesSheet } from './settings-screen-frame'
import { useThemedStyles } from '../theme/themed-styles'

function fontOptions(t: Translate): PickerOption<NativeChatFont>[] {
  // The phone's OS, not the page's 'web'.
  const ios = hostOs() === 'ios'
  return [
    {
      value: 'system',
      label: t('settings.nativeChatText.fontSystem', 'System'),
      subtitle: ios ? 'SF Pro' : 'Roboto'
    },
    {
      value: 'serif',
      label: t('settings.nativeChatText.fontSerif', 'Serif'),
      subtitle: ios ? 'New York' : 'Noto Serif',
      fontFamily: nativeChatFontFamily('serif')
    },
    {
      value: 'mono',
      label: t('settings.nativeChatText.fontMono', 'Monospace'),
      subtitle: t('settings.nativeChatText.fontMonoSubtitle', 'Same as code'),
      fontFamily: nativeChatFontFamily('mono')
    }
  ]
}

export default function NativeChatSettingsScreen({ onBack }: { onBack?: () => void }) {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const { settings, stored } = useNativeChatTextSettingsSnapshot()
  const collapseCommands = useNativeChatCollapseCommands()
  const collapseCommandsLabel = t(
    'settings.nativeChatCommands.collapseByDefault',
    'Collapse all commands by default'
  )
  const [fontPickerOpen, setFontPickerOpen] = useState(false)
  const [draggedSize, setDraggedSize] = useState<number | null>(null)
  const size = draggedSize ?? settings.size
  const fonts = fontOptions(t)
  const insets = useSafeAreaInsets()
  const { message, action, showActionToast } = useTransientToast()
  const reset = () => {
    const undo = resetNativeChatTextSettings()
    if (undo) {
      showActionToast(t('settings.nativeChatText.resetDone', 'Text settings reset'), {
        label: t('common.undo', 'Undo'),
        onPress: undo
      })
    }
  }

  // The slider's gesture needs a root here, as Terminal settings has.
  return (
    <GestureHandlerRootView style={settingsScreenStyles.container}>
      <SettingsScreen
        title={t('settings.menuItems.chat', 'Chat')}
        onBack={onBack ?? (() => router.back())}
        overlays={
          <>
            <PickerModal<NativeChatFont>
              visible={fontPickerOpen}
              title={t('settings.nativeChatText.fontPickerTitle', 'Chat font')}
              options={fonts}
              selected={settings.font}
              onSelect={(font) => void updateNativeChatTextSettings({ font })}
              onClose={() => setFontPickerOpen(false)}
            />
            <TransientToast message={message} action={action} bottomInset={insets.bottom} />
          </>
        }
      >
        <NativeChatTextPreview size={size} />
        <SettingsSection
          title={t('settings.nativeChatText.heading', 'Text')}
          footer={t('settings.nativeChatText.footer', 'Text size is also in each chat’s menu.')}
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
          title={t('settings.nativeChatCommands.heading', 'Commands')}
          footer={t(
            'settings.nativeChatCommands.collapseByDefaultDescription',
            'Show each group of commands and steps as one summary. Tap a summary to open it.'
          )}
        >
          <ListRow
            key="collapseCommands"
            title={collapseCommandsLabel}
            accessory={
              <MobileSwitch
                accessibilityLabel={collapseCommandsLabel}
                value={collapseCommands}
                onValueChange={setNativeChatCollapseCommands}
              />
            }
          />
        </SettingsSection>

        <Presence>
          {stored ? (
            <SettingsSection>
              <ListRow
                key="reset"
                title={t('settings.nativeChatText.reset', 'Reset text settings')}
                onPress={reset}
                testID="chat-text-reset"
              />
            </SettingsSection>
          ) : null}
        </Presence>
      </SettingsScreen>
    </GestureHandlerRootView>
  )
}
