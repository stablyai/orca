import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { PredictionActivity } from './PredictionActivity'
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
        description="Press Tab to fill the draft. Predictions may count as extra model requests."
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
  setup: () => {
    window.api.runtime.call = async () => ({
      id: 'fixture',
      ok: true,
      _meta: { runtimeId: 'local' },
      result: {
        settings: {
          nativeChatPredictionPolicy: { currentAgent: true },
          nativeChatPromptSuggestionPredictor: { mode: 'agent', agentId: 'antigravity' }
        }
      }
    })
  },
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

function ActivityPreview() {
  const [accepted, setAccepted] = useState(3)
  return (
    <SettingsGroup id="chat-suggestion-activity" title="Suggested prompts">
      <PredictionActivity
        onRefresh={() => setAccepted(4)}
        report={{
          agent: 'pi',
          source: 'session',
          status: 'suggestion',
          requested: 'example/flash',
          actual: 'example/flash',
          effort: 'low',
          elapsedMs: 1408,
          input: 39,
          output: 53,
          cacheRead: 23296,
          cacheWrite: 0,
          cacheHit: 0.9983,
          costUsd: 0.0001075,
          totals: {
            attempts: 8,
            displayed: 6,
            accepted,
            metered: 7,
            priced: 5,
            knownCostUsd: 0.0006
          }
        }}
      />
    </SettingsGroup>
  )
}

export const activity = defineFixture({
  width: 640,
  render: () => <ActivityPreview />
})
