import {
  DEFAULT_NATIVE_CHAT_CODE_FONT_SIZE,
  DEFAULT_NATIVE_CHAT_FONT_SIZE,
  DEFAULT_NATIVE_CHAT_LINE_HEIGHT,
  MAX_NATIVE_CHAT_CODE_FONT_SIZE,
  MAX_NATIVE_CHAT_FONT_SIZE,
  MAX_NATIVE_CHAT_LINE_HEIGHT,
  MIN_NATIVE_CHAT_CODE_FONT_SIZE,
  MIN_NATIVE_CHAT_FONT_SIZE,
  MIN_NATIVE_CHAT_LINE_HEIGHT,
  normalizeNativeChatAppearanceSettings,
  resetNativeChatAppearanceSettings,
  resolveNativeChatAppearanceSettings,
  type NativeChatAppearanceSettings
} from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { useAppStore } from '../../../../store/index'
import { formatPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { AppearanceChatContrastControls } from './AppearanceChatContrastControls'
import { ChatFontFamilySetting } from './ChatFontFamilySetting'
import { ResetWithUndoButton } from '../../../reset-with-undo/ResetWithUndoButton'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl
} from '../../form-controls/SettingsFormControls'
import {
  chatTerminalControlledHint,
  chatTerminalControlledTooltip,
  getChatAppearanceEntriesByKey,
  getChatWidthOptions
} from './chat-appearance-search'
import {
  NATIVE_CHAT_APPEARANCE_RESET_KEY,
  sameNativeChatAppearance,
  writeNativeChatAppearance
} from '../../../native-chat/appearance/native-chat-appearance-write'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

// Rejects on failure (the page's writer only logs), so Reset and Undo can tell they failed.
const persistOrThrow = (updates: Partial<GlobalSettings>): Promise<void> =>
  useAppStore.getState().updateSettingsOrThrow(updates)

export type AppearanceChatSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisiblePrimary?: boolean
  fontSuggestions?: string[]
  onRequestFontSuggestions?: () => void
}

export function AppearanceChatSection({
  settings,
  updateSettings,
  fontSuggestions,
  onRequestFontSuggestions,
  forceVisiblePrimary = false
}: AppearanceChatSectionProps): React.JSX.Element {
  const t = useTranslate()
  const appearance = resolveNativeChatAppearanceSettings(settings.nativeChatAppearance)
  const matching = appearance.matchTerminalInterface
  const keybindings = useAppStore((state) => state.keybindings)
  const increase = formatPrimaryShortcutLabel('zoom.in', keybindings)
  const decrease = formatPrimaryShortcutLabel('zoom.out', keybindings)
  const entries = getChatAppearanceEntriesByKey({ increase, decrease }, t)
  const update = (updates: NativeChatAppearanceSettings): void => {
    void writeNativeChatAppearance(
      (current) => normalizeNativeChatAppearanceSettings({ ...current, ...updates }),
      updateSettings
    )
  }
  return (
    <>
      <AppearanceChatContrastControls
        appearance={appearance}
        onChange={update}
        forceVisiblePrimary={forceVisiblePrimary}
      />
      <ChatFontFamilySetting
        settings={settings}
        onChange={(fontFamily) => update({ fontFamily })}
        fontSuggestions={fontSuggestions}
        onRequestFontSuggestions={onRequestFontSuggestions}
        forceVisible={forceVisiblePrimary}
      />
      <SearchableSetting
        id={entries.textSize.targetSectionId}
        {...entries.textSize}
        forceVisible={forceVisiblePrimary}
      >
        <NumberField
          label={entries.textSize.title}
          description={matching ? chatTerminalControlledHint(t) : entries.textSize.description}
          value={appearance.fontSize}
          defaultValue={matching ? undefined : DEFAULT_NATIVE_CHAT_FONT_SIZE}
          disabled={matching}
          disabledReason={chatTerminalControlledTooltip(t)}
          min={MIN_NATIVE_CHAT_FONT_SIZE}
          max={MAX_NATIVE_CHAT_FONT_SIZE}
          integer
          suffix={t('settings.appearance.chat.pixels', 'px')}
          onChange={(fontSize) => update({ fontSize })}
        />
      </SearchableSetting>
      <SearchableSetting
        id={entries.codeTextSize.targetSectionId}
        {...entries.codeTextSize}
        forceVisible={forceVisiblePrimary}
      >
        <NumberField
          label={entries.codeTextSize.title}
          description={matching ? chatTerminalControlledHint(t) : entries.codeTextSize.description}
          value={appearance.codeFontSize}
          defaultValue={matching ? undefined : DEFAULT_NATIVE_CHAT_CODE_FONT_SIZE}
          disabled={matching}
          disabledReason={chatTerminalControlledTooltip(t)}
          min={MIN_NATIVE_CHAT_CODE_FONT_SIZE}
          max={MAX_NATIVE_CHAT_CODE_FONT_SIZE}
          integer
          suffix={t('settings.appearance.chat.pixels', 'px')}
          onChange={(codeFontSize) => update({ codeFontSize })}
        />
      </SearchableSetting>
      <SearchableSetting
        id={entries.lineHeight.targetSectionId}
        {...entries.lineHeight}
        forceVisible={forceVisiblePrimary}
      >
        <NumberField
          label={entries.lineHeight.title}
          description={entries.lineHeight.description}
          value={appearance.lineHeight}
          defaultValue={DEFAULT_NATIVE_CHAT_LINE_HEIGHT}
          min={MIN_NATIVE_CHAT_LINE_HEIGHT}
          max={MAX_NATIVE_CHAT_LINE_HEIGHT}
          step={0.1}
          placeholder={`${MIN_NATIVE_CHAT_LINE_HEIGHT}-${MAX_NATIVE_CHAT_LINE_HEIGHT}`}
          onChange={(lineHeight) => update({ lineHeight })}
        />
      </SearchableSetting>
      <SearchableSetting
        id={entries.width.targetSectionId}
        {...entries.width}
        forceVisible={forceVisiblePrimary}
      >
        <SettingsRow
          label={entries.width.title}
          description={entries.width.description}
          control={
            <SettingsSegmentedControl
              value={appearance.width}
              onChange={(width) => update({ width })}
              options={getChatWidthOptions(t)}
              ariaLabel={entries.width.title}
            />
          }
        />
      </SearchableSetting>
      <SearchableSetting
        id={entries.reset.targetSectionId}
        {...entries.reset}
        forceVisible={forceVisiblePrimary}
      >
        <SettingsRow
          label={entries.reset.title}
          description={entries.reset.description}
          control={
            <ResetWithUndoButton
              variant="outline"
              size="sm"
              resetKey={NATIVE_CHAT_APPEARANCE_RESET_KEY}
              undoLabel={t('settings.appearance.chat.resetUndoLabel', 'Chat appearance')}
              onReset={async () => {
                let previous: NativeChatAppearanceSettings | undefined
                let afterReset: NativeChatAppearanceSettings | undefined
                const saved = await writeNativeChatAppearance(
                  (current) => {
                    previous = current
                    afterReset = resetNativeChatAppearanceSettings(current)
                    return afterReset
                  },
                  persistOrThrow,
                  { isReset: true }
                )
                // The button stays visible at the defaults, where Reset changes nothing.
                if (!saved || sameNativeChatAppearance(previous, afterReset)) {
                  return undefined
                }
                // A change from outside this writer (e.g. another window) still wins over Undo.
                return () =>
                  writeNativeChatAppearance(
                    (current) =>
                      sameNativeChatAppearance(current, afterReset) ? previous : current,
                    persistOrThrow
                  )
              }}
            >
              {t('settings.appearance.chat.reset', 'Reset')}
            </ResetWithUndoButton>
          }
        />
      </SearchableSetting>
    </>
  )
}
