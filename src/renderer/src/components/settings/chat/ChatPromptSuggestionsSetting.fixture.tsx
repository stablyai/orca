import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { ChatPromptSuggestionsSetting } from './ChatPromptSuggestionsSetting'
import { appStoreActions } from '@/store/actions'

function PromptSuggestionsPreview(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  return settings ? (
    <SettingsGroup id="chat-behavior-preview" title="Behavior">
      <ChatPromptSuggestionsSetting
        settings={settings}
        updateSettings={updateSettings}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        title="Suggested prompts"
        description="Press Tab to accept. Each suggestion counts as an extra Claude or Codex request."
      />
    </SettingsGroup>
  ) : null
}

const withSettings = (settings: Partial<GlobalSettings>) => ({
  settings: { ...getDefaultSettings('/home/fixture'), ...settings }
})

export const off = defineFixture({
  width: 680,
  store: withSettings({
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: false
  }),
  render: () => <PromptSuggestionsPreview />
})

export const enabledAuto = defineFixture({
  width: 680,
  store: withSettings({
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: true,
    nativeChatPromptSuggestionPredictor: { mode: 'auto' }
  }),
  render: () => <PromptSuggestionsPreview />
})

export const enabledAntigravity = defineFixture({
  width: 680,
  store: withSettings({
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: true,
    nativeChatPromptSuggestionPredictor: { mode: 'agent', agentId: 'antigravity' }
  }),
  render: () => <PromptSuggestionsPreview />
})

export const savedDisabledPredictor = defineFixture({
  width: 680,
  store: withSettings({
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: true,
    nativeChatPromptSuggestionPredictor: { mode: 'agent', agentId: 'claude' },
    disabledTuiAgents: ['claude']
  }),
  render: () => <PromptSuggestionsPreview />
})
