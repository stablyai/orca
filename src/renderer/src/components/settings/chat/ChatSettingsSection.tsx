import { useTranslate } from '@/i18n/use-translate'
import { createAgentSettingsUpdateQueue } from '@/lib/agent-session/launch/agent-settings-update-queue'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { applyPromptRewritePatch } from '../../../../../shared/native-chat/input/composer/prompt-rewrite-settings'
import { AppearanceChatSection } from '../appearance/chat/AppearanceChatSection'
import { ChatBehaviorSetting } from './ChatBehaviorSetting'
import { ChatNamingSetting } from './ChatNamingSetting'
import { useRef } from 'react'
import { PromptRewriteSetting } from './PromptRewriteSetting'
import { NativeChatInlineVisualsSetting } from './NativeChatInlineVisualsSetting'
import { SettingsSection } from '../section-layout/SettingsSection'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch, type SettingsSearchEntry } from '../search/settings-search'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'

import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getChatAppearanceSearchEntries } from '../appearance/chat/chat-appearance-search'
import { ChatTurnActivitySetting } from './ChatTurnActivitySetting'
import { getChatTurnActivityTitle } from './chat-turn-activity-search'
import { getChatBehaviorTitle } from './chat-behavior-search'
import { AgentDefaultSurfaceSection } from '../agents/surfaces/AgentDefaultSurfaceSection'
import { ChatAgentLaunchSettings } from './ChatAgentLaunchSettings'
import { getChatLaunchEntriesByKey } from './chat-launch-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'

const enqueueRewriteUpdate = createAgentSettingsUpdateQueue()

export function ChatSettingsSection({
  settings,
  updateSettings,
  fontSuggestions,
  onRequestFontSuggestions,
  writeSourceControlAiSettings,
  onChatPromptDirtyChange,
  chatPromptDiscardSignal,
  hasUnsavedChatPromptChanges = false,
  searchEntries,
  showDesktopOnlySettings,
  hostScope,
  isMounted
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  fontSuggestions?: string[]
  onRequestFontSuggestions?: () => void
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
  onChatPromptDirtyChange?: (dirty: boolean) => void
  chatPromptDiscardSignal?: number
  hasUnsavedChatPromptChanges?: boolean
  searchEntries: SettingsSearchEntry[]
  showDesktopOnlySettings: boolean
  hostScope: SettingsHostScope
  isMounted: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const unsaved = useRef({ names: false, rewrite: false })
  function trackChanges(key: 'names' | 'rewrite', dirty: boolean): void {
    unsaved.current[key] = dirty
    onChatPromptDirtyChange?.(unsaved.current.names || unsaved.current.rewrite)
  }
  const query = useAppStoreKey('settingsSearchQuery')
  const title = t('settings.appearance.chat.title', 'Chat UI')
  const appearanceTitle = t('auto.components.settings.Settings.2b4474780a', 'Appearance')
  const launchEntries = getChatLaunchEntriesByKey(t)
  const showAllBehavior = matchesSettingsSearch(query, [
    { title },
    { title: getChatBehaviorTitle(t) }
  ])
  return (
    <SettingsSection
      id="chat"
      title={title}
      description={t('settings.chat.description', 'Choose how chats look and behave.')}
      searchEntries={searchEntries}
      forceVisible={hasUnsavedChatPromptChanges}
    >
      {isMounted ? (
        <>
          {showDesktopOnlySettings ? (
            <>
              <SearchableSetting
                {...launchEntries.default}
                id={launchEntries.default.targetSectionId}
                className="max-w-none"
                forceVisible={matchesSettingsSearch(query, [{ title }])}
              >
                <AgentDefaultSurfaceSection settings={settings} presentation="switch" />
              </SearchableSetting>
              <SearchableSetting
                {...launchEntries.agents}
                id={launchEntries.agents.targetSectionId}
                className="max-w-none"
                forceVisible={matchesSettingsSearch(query, [{ title }])}
              >
                <ChatAgentLaunchSettings settings={settings} updateSettings={updateSettings} />
              </SearchableSetting>
            </>
          ) : null}
          {matchesSettingsSearch(query, [{ title }, ...getChatAppearanceSearchEntries(t)]) ? (
            <SettingsGroup id="chat-appearance" title={appearanceTitle}>
              <AppearanceChatSection
                settings={settings}
                updateSettings={updateSettings}
                fontSuggestions={fontSuggestions}
                onRequestFontSuggestions={onRequestFontSuggestions}
                forceVisiblePrimary={matchesSettingsSearch(query, [
                  { title },
                  { title: appearanceTitle }
                ])}
              />
            </SettingsGroup>
          ) : null}
          <ChatTurnActivitySetting
            settings={settings}
            updateSettings={updateSettings}
            forceVisible={matchesSettingsSearch(query, [
              { title },
              { title: getChatTurnActivityTitle(t) }
            ])}
          />
          {showDesktopOnlySettings ? (
            <NativeChatInlineVisualsSetting
              settings={settings}
              updateSettings={updateSettings}
              forceVisible={matchesSettingsSearch(query, [{ title }])}
            />
          ) : null}
          <ChatBehaviorSetting
            settings={settings}
            updateSettings={updateSettings}
            hostScope={hostScope}
            forceVisible={showAllBehavior}
          />
          {showDesktopOnlySettings ? (
            <ChatNamingSetting
              key={chatPromptDiscardSignal}
              settings={settings}
              updateSettings={updateSettings}
              writeSourceControlAiSettings={writeSourceControlAiSettings}
              hostScope={hostScope}
              onDirtyChange={(dirty) => trackChanges('names', dirty)}
              forceVisible={
                matchesSettingsSearch(query, [{ title }]) || hasUnsavedChatPromptChanges
              }
            />
          ) : null}
          {showDesktopOnlySettings ? (
            <PromptRewriteSetting
              key={`rewrite-${chatPromptDiscardSignal}`}
              settings={settings}
              writePromptRewriteSettings={(patch) =>
                enqueueRewriteUpdate({
                  getSettings: () => useAppStore.getState().settings,
                  fallbackSettings: settings,
                  updateSettings: appStoreActions.updateSettingsOrThrow,
                  buildUpdate: (current) => ({
                    nativeChatPromptRewrite: applyPromptRewritePatch(current, patch)
                  })
                })
              }
              writeSourceControlAiSettings={writeSourceControlAiSettings}
              onDirtyChange={(dirty) => trackChanges('rewrite', dirty)}
              forceVisible={matchesSettingsSearch(query, [{ title }])}
            />
          ) : null}
        </>
      ) : null}
    </SettingsSection>
  )
}
