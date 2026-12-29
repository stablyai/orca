// One installed Slack workspace's body in the connector panel: the owner, then who else can ask.
import React from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import {
  slackPostsAsComputer,
  type ConnectorBotSlackState
} from '../../../../../shared/connector-bot-slack-contract'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { BotSlackPostAs } from './BotSlackPostAs'
import { SlackOwnerRow } from './SlackOwnerRow'
import { useSlackWhoCanAsk } from './use-slack-who-can-ask'

export function BotSlackSection({
  bot,
  slack
}: {
  bot: Bot
  slack: Extract<ConnectorBotSlackState, { state: 'installed' }>
}): React.JSX.Element {
  const people = useSlackWhoCanAsk(bot, slack.teamId)
  return (
    <BotWhoCanAskInsetList
      bot={bot}
      service={people}
      ownerRows={(owner) => (
        <>
          <SlackOwnerRow bot={bot} slack={slack} owner={owner} />
          {slackPostsAsComputer(slack) ? <BotSlackPostAs bot={bot} slack={slack} /> : null}
        </>
      )}
    />
  )
}
