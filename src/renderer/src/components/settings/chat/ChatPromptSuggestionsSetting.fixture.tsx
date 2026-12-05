import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getChatBehaviorEntriesByKey } from './chat-behavior-search'
import { ChatPromptSuggestionsSetting } from './ChatPromptSuggestionsSetting'

function ChatPromptSuggestionsPreview(): React.JSX.Element | null {
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const entry = getChatBehaviorEntriesByKey().promptSuggestions
  return settings ? (
    <div className="bg-background p-6">
      <ChatPromptSuggestionsSetting
        settings={settings}
        updateSettings={updateSettings}
        writeSourceControlAiSettings={async () => {}}
        title={entry.title}
        description={entry.description}
        promptSuggestionsEnabled={settings.nativeChatPromptSuggestions !== false}
      />
    </div>
  ) : null
}

const withSettings = (settings: Partial<GlobalSettings>) => ({
  settings: { ...getDefaultSettings('/home/fixture'), ...settings }
})

export const off = defineFixture({
  width: 720,
  store: withSettings({ nativeChatPromptSuggestions: false }),
  render: () => <ChatPromptSuggestionsPreview />
})

export const suggestionsOn = defineFixture({
  width: 720,
  store: withSettings({
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: false
  }),
  render: () => <ChatPromptSuggestionsPreview />
})

export const fallbackOn = defineFixture({
  width: 720,
  store: withSettings({
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: true
  }),
  render: () => <ChatPromptSuggestionsPreview />
})
