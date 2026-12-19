import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { ComposerUsageDisplayPicker } from '../composer-usage/ComposerUsageDisplayPicker'
import { ComposerUsageWindowPicker } from '../composer-usage/ComposerUsageWindowPicker'
import { useSideRailStrip } from '../layout/side-rail'
import {
  setRailRingsDuringChats,
  useRailRingsDuringChats
} from '../rail-usage/rail-rings-during-chats-preference'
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
  setBackSwitcherHoldDelay,
  useBackSwitcherHoldDelay,
  type BackSwitcherHoldDelayOption
} from '../session/back-switcher/back-switcher-hold-delay-preference'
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

function backSwitcherHoldDelayOptions(t: Translate): PickerOption<BackSwitcherHoldDelayOption>[] {
  return [
    {
      value: 'off',
      label: t('settings.nativeChatSettingsScreen.backHoldDelayOff', 'Off'),
      subtitle: t(
        'settings.nativeChatSettingsScreen.backHoldDelayOffHint',
        'Back button always navigates back immediately'
      )
    },
    {
      value: '250',
      label: t('settings.nativeChatSettingsScreen.backHoldDelay250', '0.25s'),
      subtitle: t('settings.nativeChatSettingsScreen.backHoldDelay250Hint', '250 ms')
    },
    {
      value: '500',
      label: t('settings.nativeChatSettingsScreen.backHoldDelay500', '0.5s'),
      subtitle: t('settings.nativeChatSettingsScreen.backHoldDelay500Hint', '500 ms (Default)')
    },
    {
      value: '750',
      label: t('settings.nativeChatSettingsScreen.backHoldDelay750', '0.75s'),
      subtitle: t('settings.nativeChatSettingsScreen.backHoldDelay750Hint', '750 ms')
    },
    {
      value: '1000',
      label: t('settings.nativeChatSettingsScreen.backHoldDelay1000', '1.0s'),
      subtitle: t('settings.nativeChatSettingsScreen.backHoldDelay1000Hint', '1000 ms')
    }
  ]
}

export default function NativeChatSettingsScreen({ onBack }: { onBack?: () => void }) {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const t = useMobileTranslation()
  const router = useRouter()
  const { settings, stored } = useNativeChatTextSettingsSnapshot()
  const [fontPickerOpen, setFontPickerOpen] = useState(false)
  const [holdDelayPickerOpen, setHoldDelayPickerOpen] = useState(false)
  const [draggedSize, setDraggedSize] = useState<number | null>(null)
  const size = draggedSize ?? settings.size
  const fonts = fontOptions(t)
  const holdDelayOptions = backSwitcherHoldDelayOptions(t)
  const holdDelay = useBackSwitcherHoldDelay()

  const hasSideRail = useSideRailStrip() !== null
  const ringsDuringChats = useRailRingsDuringChats()
  const ringsLabel = t(
    'settings.nativeChatSettingsScreen.railRingsDuringChats',
    'Show usage rings in the side rail during chats'
  )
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
            <PickerModal<BackSwitcherHoldDelayOption>
              visible={holdDelayPickerOpen}
              title={t(
                'settings.nativeChatSettingsScreen.backHoldDelayPickerTitle',
                'Quick switcher hold delay'
              )}
              subtitle={t(
                'settings.nativeChatSettingsScreen.backHoldDelayPickerSubtitle',
                'How long to hold the rail Back button before the chat switcher opens.'
              )}
              options={holdDelayOptions}
              selected={holdDelay}
              onSelect={setBackSwitcherHoldDelay}
              onClose={() => setHoldDelayPickerOpen(false)}
            />
          </>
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

        <SettingsSection
          title={t('settings.nativeChatSettingsScreen.composerUsageHeading', 'COMPOSER USAGE')}
          footer={t(
            'settings.nativeChatSettingsScreen.composerUsageDescription',
            'Chat and agent terminal composers show your agent plan as used or left. Tap the meter for every window, reset times and pace.'
          )}
        >
          <ComposerUsageWindowPicker inSettings />
          <ComposerUsageDisplayPicker inSettings />
          {hasSideRail ? (
            <ListRow
              key="railRings"
              title={ringsLabel}
              subtitle={t(
                'settings.nativeChatSettingsScreen.railRingsDuringChatsHint',
                'When a chat leaves the status column free. A chat that fills the column always hides them.'
              )}
              accessory={
                <MobileSwitch
                  accessibilityLabel={ringsLabel}
                  value={ringsDuringChats}
                  onValueChange={setRailRingsDuringChats}
                  testID="rail-rings-during-chats"
                />
              }
            />
          ) : null}
        </SettingsSection>
        {hasSideRail ? (
          <SettingsSection
            title={t('settings.nativeChatSettingsScreen.sideRailHeading', 'SIDE RAIL')}
            footer={t(
              'settings.nativeChatSettingsScreen.backHoldDelayFooter',
              'Controls how long to hold the rail Back button before the chat quick-switcher opens. A shorter press always navigates back normally.'
            )}
          >
            <ListRow
              key="backSwitcherHoldDelay"
              title={t(
                'settings.nativeChatSettingsScreen.backHoldDelayLabel',
                'Quick switcher hold delay'
              )}
              subtitle={t(
                'settings.nativeChatSettingsScreen.backHoldDelaySubtitle',
                'Hold the rail Back button to switch chats'
              )}
              value={holdDelayOptions.find((option) => option.value === holdDelay)?.label}
              navigates
              onPress={() => setHoldDelayPickerOpen(true)}
              testID="back-switcher-hold-delay"
            />
          </SettingsSection>
        ) : null}
      </SettingsScreen>
    </GestureHandlerRootView>
  )
}
