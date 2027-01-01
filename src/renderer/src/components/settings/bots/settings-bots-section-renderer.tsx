import { useEffect } from 'react'
import { readBots, useBots } from '@/lib/bot-catalog'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '../host-scope/SettingsHostScopePicker'
import { SettingsSection } from '../section-layout/SettingsSection'
import type { SettingsRenderContext } from '../page/settings-render-context'
import { BotSettingsView } from '../../bots/settings-view/BotSettingsView'
import {
  botSettingsKey,
  readBotSettingsPlace,
  setBotSettingsPlace
} from '@/lib/bots/settings/bot-settings-place'
import { BotsSettingsPane } from './BotsSettingsPane'
import { BOTS_SETTINGS_SECTION_ID, botIdFromSettingsSectionId } from './bot-settings-section-ids'

/** Settings › Bots, its list of computers and their bots. */
function showBotsList(): void {
  setBotSettingsPlace('page', null)
  useAppStore.getState().openSettingsTarget({ pane: 'bots', repoId: null })
}

function BotSettingsSectionBody({ botKey }: { botKey: string }): React.JSX.Element | null {
  const bot = useBots().find((entry) => botSettingsKey(entry) === botKey)
  useEffect(() => {
    // Opened from the nav, the page has no place yet; a finished delete asks for it.
    if (readBotSettingsPlace('page')?.botKey !== botKey) {
      setBotSettingsPlace('page', { botKey, page: null })
    }
    return () => {
      // Leaving the bot's page (another nav entry, closing Settings) brings it back at its root. A page
      // that closes because its bot is gone wasn't left.
      if (
        readBotSettingsPlace('page')?.botKey === botKey &&
        readBots().some((entry) => botSettingsKey(entry) === botKey)
      ) {
        setBotSettingsPlace('page', null)
      }
    }
  }, [botKey])
  // Re-key by bot so one bot's drafts never show on another's page.
  return bot ? (
    <BotSettingsView
      key={botKey}
      bot={bot}
      host="page"
      onExit={showBotsList}
      onDeleted={showBotsList}
    />
  ) : null
}

export function renderBotsSettingsSections(context: SettingsRenderContext): React.ReactNode {
  const { model, navigation, view } = context
  return navigation.navSections.map((section) => {
    if (section.id === BOTS_SETTINGS_SECTION_ID) {
      return (
        <SettingsSection
          key={section.id}
          id={section.id}
          title={section.title}
          description={section.description}
          searchEntries={navigation.getSectionSearchEntries(section.id)}
        >
          {view.isSectionMounted(section.id) ? (
            <BotsSettingsPane
              settings={model.settings}
              updateSettings={model.updateSettings}
              updateSettingsOrThrow={model.updateSettingsOrThrow}
              cleanupHostScope={model.settingsHostScope}
              cleanupHostPicker={
                shouldShowSettingsHostScopePicker(
                  model.settingsHostScope,
                  model.runtimeEnvironments
                ) ? (
                  <SettingsHostScopePicker
                    scope={model.settingsHostScope}
                    environments={model.runtimeEnvironments}
                    onChoose={model.setSettingsHostChoice}
                  />
                ) : undefined
              }
            />
          ) : null}
        </SettingsSection>
      )
    }
    const botId = botIdFromSettingsSectionId(section.id)
    if (botId === null) {
      return null
    }
    return (
      <SettingsSection
        key={section.id}
        id={section.id}
        title={translate('settings.bots.pageTitle', 'Bots > {{name}}', { name: section.title })}
        description={section.description}
        // The view's own crumb heads the page.
        hideHeader
        searchEntries={navigation.getSectionSearchEntries(section.id)}
      >
        {view.isSectionMounted(section.id) ? <BotSettingsSectionBody botKey={botId} /> : null}
      </SettingsSection>
    )
  })
}
