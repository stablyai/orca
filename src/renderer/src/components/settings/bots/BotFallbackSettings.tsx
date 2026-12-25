// A bot's fallback agents: follow the shared list, keep its own ordered list, or never move.
import { useContext } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import {
  SettingsControlsOffContext,
  SettingsInsetGroup
} from '@/components/bots/settings-view/BotSettingsRows'
import { FallbackAgentListEditor } from '@/components/settings/fallback-agents/FallbackAgentListEditor'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsFormControls'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '@/components/settings/host-scope/use-host-setting'
import { useBotHostLabel } from '@/components/bots/hosts/use-bot-host-label'
import { botTarget } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import { botLastFallbackSides } from '../../../../../shared/bots/bot-last-fallback-sides'
import {
  type BotFallbackMode,
  botFallbackMode,
  botOwnFallbackEntries,
  effectiveBotFallbackEntries
} from '../../../../../shared/bots/bot-fallback-agents'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { botFallbackModeUpdate, botOwnFallbackUpdate } from './bot-fallback-mode-edit'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

export function BotFallbackSettings({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const controlsOff = useContext(SettingsControlsOffContext)
  const settings = useAppStoreKey('settings')
  const hostLabel = useBotHostLabel(bot.hostId) ?? t('bots.teamShare.thisComputer', 'this computer')
  // The bot's host moves its chats, so its shared list is the one that host keeps.
  const hostSetting = {
    owner: botTarget(bot),
    localSettings: settings ?? {},
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  const sharedAgents = useHostSetting({
    ...hostSetting,
    settingKey: 'sharedFallbackAgents'
  }).setting
  // An older host reports no entries; its agent names are still its list.
  const sharedEntries = useHostSetting({
    ...hostSetting,
    settingKey: 'sharedFallbackEntries'
  }).setting
  const shared =
    sharedAgents.state === 'ready'
      ? {
          sharedFallbackAgents: sharedAgents.value,
          ...(sharedEntries.state === 'ready' ? { sharedFallbackEntries: sharedEntries.value } : {})
        }
      : null
  // A host from before fallback agents refuses the bot's fallback fields, so nothing here can change.
  const unsupported = sharedAgents.state === 'unsupported'
  const locked = controlsOff || unsupported
  const mode = botFallbackMode(bot)
  const effective = effectiveBotFallbackEntries(bot, shared)
  const ownSeedKnown = botFallbackModeUpdate(bot, 'own', shared) !== null
  const title = t('settings.bots.fallbackAgents', 'Fallback agents')
  // Each entry as the agent's name, then its model and effort when set.
  const names = effective
    .map((entry) =>
      entry.model
        ? `${botAgentLabel(entry.agent)} (${[entry.model, entry.effort].filter(Boolean).join(', ')})`
        : botAgentLabel(entry.agent)
    )
    .join(', ')
  const summary =
    mode === 'off'
      ? t(
          'settings.bots.fallbackOff',
          'A usage limit never moves {{name}}’s chats to another agent.',
          {
            name: bot.name
          }
        )
      : mode === 'shared' && shared === null
        ? t('settings.bots.fallbackSharedUnknown', 'Follows the shared list on {{host}}.', {
            host: hostLabel
          })
        : effective.length === 0
          ? t(
              'settings.bots.fallbackNone',
              'No agent to move to, so a usage limit never moves its chats.'
            )
          : t('settings.bots.fallbackOrder', 'After {{agent}}: {{names}}.', {
              agent: botAgentLabel(bot.agent),
              names
            })
  const last = bot.lastFallback
  return (
    <SettingsInsetGroup>
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="min-w-0 text-[13px]">
          <div className="font-medium leading-[18px]">{title}</div>
          <p className="text-xs leading-4 text-muted-foreground">
            {t(
              'settings.bots.fallbackDescription',
              'When the agent hits a usage limit, the same chat continues on the next agent. The shared list is in Settings → Agents.'
            )}
          </p>
        </div>
        <SettingsSegmentedControl<BotFallbackMode>
          ariaLabel={title}
          size="sm"
          value={mode}
          onChange={(next) => {
            const updates = next === mode ? null : botFallbackModeUpdate(bot, next, shared)
            if (updates) {
              void update(updates)
            }
          }}
          options={[
            {
              value: 'shared',
              label: t('settings.bots.fallbackShared', 'Shared list'),
              disabled: locked
            },
            {
              value: 'own',
              label: t('settings.bots.fallbackOwn', 'Own list'),
              disabled: locked || (mode !== 'own' && !ownSeedKnown)
            },
            {
              value: 'off',
              label: t('settings.bots.fallbackOffLabel', 'Off'),
              disabled: locked
            }
          ]}
        />
        {mode === 'own' ? (
          <FallbackAgentListEditor
            label={title}
            value={botOwnFallbackEntries(bot)}
            catalogTarget={hostSetting.owner}
            skipped={{
              agent: bot.agent,
              ...(bot.launch?.model ? { model: bot.launch.model } : {})
            }}
            disabled={locked}
            onChange={(next) => void update(botOwnFallbackUpdate(next))}
          />
        ) : null}
        <p className="text-xs leading-4 text-muted-foreground">
          {unsupported ? getHostSettingUnsupportedNote(hostLabel, t) : summary}
        </p>
        {last ? (
          <p className="text-xs leading-4 text-muted-foreground">
            {t('settings.bots.lastFallback', 'Last moved from {{from}} to {{to}} on {{when}}.', {
              ...botLastFallbackSides(last, botAgentLabel),
              when: new Date(last.at).toLocaleString(locale)
            })}
          </p>
        ) : null}
      </div>
    </SettingsInsetGroup>
  )
}
