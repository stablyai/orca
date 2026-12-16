import { useEffect, useState } from 'react'
import { subscribeToBotChanges, useHostBots } from '@/lib/bot-catalog'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '../host-scope/SettingsHostScopePicker'
import { SettingsSection } from '../section-layout/SettingsSection'
import type { SettingsRenderContext } from '../page/settings-render-context'
import { BotSettingsView } from '../../bots/settings-view/BotSettingsView'
import { botForSettingsLink, openBotSettingsPage } from '../../bots/bot-settings-open'
import {
  readBotSettingsPlace,
  setBotSettingsPlace
} from '../../bots/settings-view/bot-settings-place'
import { BotsSettingsPane } from './BotsSettingsPane'
import { BOTS_SETTINGS_SECTION_ID } from './bot-settings-section-ids'

/** Settings › Bots, its list of computers and their bots. */
function showBotsList(): void {
  setBotSettingsPlace('page', null)
  appStoreActions.openSettingsTarget({ pane: 'bots', repoId: null })
}

/** Take an unscoped link into the list for this visit only. Leaving cancels the wait. */
function PendingBotSettingsLink(): null {
  const [link] = useState(() => readBotSettingsPlace('page'))
  useEffect(() => {
    if (!link?.pendingHost) {
      return
    }
    if (readBotSettingsPlace('page') === link) {
      setBotSettingsPlace('page', null)
    }
    const resolve = (): void => {
      const bot = botForSettingsLink(link.botId)
      if (bot === undefined) {
        return
      }
      stop()
      if (bot && !readBotSettingsPlace('page')) {
        openBotSettingsPage(bot, link.memoryTab ? 'memory-history' : (link.page ?? undefined))
      }
    }
    const stop = subscribeToBotChanges(resolve)
    resolve()
    return stop
  }, [link])
  return null
}

function BotSettingsSectionBody({ target }: { target: BotRef }): React.JSX.Element | null {
  const { hostId, id } = target
  const bot = useHostBots(hostId).find((entry) => entry.id === id)
  // Leaving the bot's page (another nav entry, closing Settings) brings it back at its root.
  useEffect(
    () => () => {
      if (readBotSettingsPlace('page', { hostId, id })) {
        setBotSettingsPlace('page', null)
      }
    },
    [hostId, id]
  )
  // Re-key by bot so one bot's drafts never show on another's page.
  return bot ? (
    <BotSettingsView
      key={botRefKey(bot)}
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
          <PendingBotSettingsLink key={model.pendingNavRequestTick} />
          {view.isSectionMounted(section.id) ? (
            <BotsSettingsPane
              settings={model.settings}
              updateSettings={model.updateSettings}
              updateCleanupSettings={model.updateSettingsOrThrow}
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
    if (!section.bot) {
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
        {view.isSectionMounted(section.id) ? <BotSettingsSectionBody target={section.bot} /> : null}
      </SettingsSection>
    )
  })
}
