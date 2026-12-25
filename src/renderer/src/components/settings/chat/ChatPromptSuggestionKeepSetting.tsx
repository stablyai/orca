import { useId } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  NATIVE_CHAT_PROMPT_SUGGESTION_KEEP_CHOICES,
  nativeChatPromptSuggestionKeep
} from '#shared/native-chat/settings/native-chat-appearance-settings'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

export function ChatPromptSuggestionKeepSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const keepLabelId = useId()
  return (
    <div className="ml-2 border-l border-border/60 pl-4">
      <SettingsRow
        label={t(
          'components.settings.nativeChat.promptSuggestionKeepTitle',
          'Remove unused suggestions after'
        )}
        description={t(
          'components.settings.nativeChat.promptSuggestionKeepCopy',
          'Number of messages you send in the chat. Until then the suggestion stays above the message box, even while you type something else.'
        )}
        labelId={keepLabelId}
        control={
          <SettingsSegmentedControl
            size="sm"
            ariaLabelledBy={keepLabelId}
            value={nativeChatPromptSuggestionKeep(settings)}
            onChange={(value) => updateSettings({ nativeChatPromptSuggestionKeep: value })}
            options={NATIVE_CHAT_PROMPT_SUGGESTION_KEEP_CHOICES.map((value) => ({
              value,
              label:
                value === 'never'
                  ? t('components.settings.nativeChat.promptSuggestionKeepNever', 'Never')
                  : value
            }))}
          />
        }
      />
    </div>
  )
}
