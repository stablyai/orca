import { useEffect } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBotAccess } from '@/lib/bots/use-bot-member-limit'
import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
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
  const access = useBotAccess(bot ?? { hostId: LOCAL_EXECUTION_HOST_ID })
  // Leaving the bot's page (another nav entry, closing Settings) brings it back at its root.
  useEffect(
    () => () => {
      if (readBotSettingsPlace('page')?.botKey === botKey) {
        setBotSettingsPlace('page', null)
      }
    },
    [botKey]
  )
  // Re-key by bot so one bot's drafts never show on another's page.
  if (!bot) {
    return null
  }
  return access === 'use' ? (
    <BotNotToChange bot={bot} />
  ) : (
    <BotSettingsView
      key={botKey}
      bot={bot}
      host="page"
      onExit={showBotsList}
      onDeleted={showBotsList}
    />
  )
}

/** The open page of a bot this person may no longer change. */
function BotNotToChange({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const reason = botMemberReason(bot)
  return (
    <div className="space-y-3 text-sm">
      <p>
        {t('bots.settingsView.notYours', 'You can’t change {{name}}’s settings.', {
          name: bot.name
        })}
      </p>
      {reason ? <p className="text-muted-foreground">{reason}</p> : null}
      <Button variant="outline" size="sm" onClick={showBotsList}>
        {t('bots.settingsView.backToBots', 'Back to Bots')}
      </Button>
    </div>
  )
}

export function renderBotsSettingsSections(context: SettingsRenderContext): React.ReactNode {
  const { model, navigation, view } = context
  const pin = model.isWebClient ? undefined : model.settingsHostPin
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
                  model.runtimeEnvironments,
                  pin?.value
                ) ? (
                  <SettingsHostScopePicker
                    scope={model.settingsHostScope}
                    environments={model.runtimeEnvironments}
                    pin={pin}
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
