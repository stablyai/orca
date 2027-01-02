// One installed Slack workspace's body, the same in the connector panel and the after-install dialog:
// how to ask, Who can ask, who messages typed in Orca show as, and its owner's progress updates switch.
import React from 'react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { SettingsInsetGroup, SettingsInsetRow } from '../settings-view/BotSettingsRows'
import { updateBotReporting } from '../settings-view/bot-update-reporting'
import { useBotConnectorPaged } from '@/lib/bots/settings/bot-connector-page'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import { BotSlackPostAs } from './BotSlackPostAs'
import { SlackOwnerRow } from './SlackOwnerRow'
import { useSlackWhoCanAsk } from './use-slack-who-can-ask'

export function BotSlackSection({
  bot,
  slack,
  setupState
}: {
  bot: Bot
  slack: Extract<ConnectorBotSlackState, { state: 'installed' }>
  /** The after-install dialog's install link state: its identity pick applies at once. */
  setupState?: string
}): React.JSX.Element {
  const t = useTranslate()
  const people = useSlackWhoCanAsk(bot, slack.teamId)
  // On the connector's own page each part is a captioned card; the dialog reads as one block.
  const paged = useBotConnectorPaged()
  const progressTitle = t('bots.slack.progress.title', 'Progress updates')
  return (
    <div>
      <BotConnectorSection title={paged ? t('bots.connector.howToAsk', 'How to ask') : undefined}>
        <p className="mb-3 text-xs leading-5 text-muted-foreground">
          <BotHowToAsk
            text={t(
              'bots.slack.mentionLine',
              'Mention <code>@{{name}}</code> in a channel or DM.',
              {
                name: bot.name,
                ...HOW_TO_ASK_ESCAPED
              }
            )}
          />
        </p>
      </BotConnectorSection>
      <BotWhoCanAskInsetList
        bot={bot}
        service={people}
        ownerRow={slack.needsOwner ? <SlackOwnerRow bot={bot} slack={slack} /> : undefined}
      />
      <BotConnectorSection>
        <BotSlackPostAs
          bot={bot}
          slack={slack}
          setupState={setupState}
          className={paged ? undefined : 'mt-3 px-3'}
        />
      </BotConnectorSection>
      {bot.shareViewer ? null : (
        <SettingsInsetGroup
          className={paged ? 'mt-3.5 *:border *:border-border *:bg-card' : 'mt-3'}
        >
          <SettingsInsetRow
            title={progressTitle}
            detail={t(
              'bots.slack.progress.detail',
              'Show what the bot is running in its “Working on…” messages, in every Slack workspace. When off, Slack may still show those messages.'
            )}
            wrapDetail
            end={
              <Switch
                size="compact"
                checked={bot.slackProgress !== false}
                aria-label={progressTitle}
                onCheckedChange={(slackProgress) => void updateBotReporting(bot, { slackProgress })}
              />
            }
          />
        </SettingsInsetGroup>
      )}
    </div>
  )
}
