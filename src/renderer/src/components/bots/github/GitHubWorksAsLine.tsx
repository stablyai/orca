import React from 'react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { GitHubWorksAs } from '#shared/connectors/connector-works-as'
import { joinSentences } from '#shared/text/sentence-joining'
import { ConnectorWorksAsLine } from '../connectors/ConnectorWorksAsLine'
import { HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import { GH_AUTH_LOGIN } from './GhSignedOutLine'
import { gitHubPushesAs } from './bot-github-copy'

export function GitHubWorksAsLine({
  bot,
  worksAs,
  onConnect
}: {
  bot: Pick<Bot, 'hostId' | 'name'>
  worksAs: GitHubWorksAs
  /** Connects an account; none where this person can't. */
  onConnect?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const computer = useBotComputerLabel(bot.hostId)
  const host = computer ?? t('bots.github.worksAs.thisComputer', 'this computer')
  const values = { host, ...HOW_TO_ASK_ESCAPED }
  if (worksAs.kind === 'stopped') {
    const who = { name: worksAs.name, bot: bot.name, ...HOW_TO_ASK_ESCAPED }
    return (
      <ConnectorWorksAsLine
        warning
        text={
          onConnect
            ? t(
                'bots.github.worksAs.stoppedConnect',
                'The sign-in of @{{name}} stopped working. {{bot}} does no GitHub work until it is connected again. <action>Connect again</action>',
                who
              )
            : t(
                'bots.github.worksAs.stopped',
                'The sign-in of @{{name}} stopped working. {{bot}} does no GitHub work until it is connected again.',
                who
              )
        }
        onAction={onConnect}
      />
    )
  }
  if (worksAs.kind === 'account' && worksAs.connected) {
    return (
      <ConnectorWorksAsLine
        text={t('bots.github.worksAs.connected', 'Works as @{{name}}.', {
          name: worksAs.name,
          ...HOW_TO_ASK_ESCAPED
        })}
      />
    )
  }
  if (worksAs.kind === 'account') {
    return (
      <ConnectorWorksAsLine
        text={t('bots.github.worksAs.account', 'Works as @{{name}}, from gh on {{host}}.', {
          name: worksAs.name,
          ...values
        })}
      />
    )
  }
  if (worksAs.kind === 'none') {
    return (
      <ConnectorWorksAsLine
        text={t('bots.github.worksAs.none', '{{bot}} can’t work on GitHub on {{host}} yet.', {
          bot: bot.name,
          ...values
        })}
      />
    )
  }
  if (worksAs.onTeam) {
    return (
      <ConnectorWorksAsLine
        text={
          onConnect
            ? t(
                'bots.github.worksAs.appConnect',
                'Works as orca-bots. <action>Connect an account</action>'
              )
            : t('bots.github.worksAs.appTeam', 'Works as orca-bots.')
        }
        onAction={onConnect}
      />
    )
  }
  if (worksAs.pushesAsPerson) {
    return (
      <ConnectorWorksAsLine
        text={joinSentences([
          t('bots.github.worksAs.appTeam', 'Works as orca-bots.'),
          gitHubPushesAs(bot, computer, HOW_TO_ASK_ESCAPED)
        ])}
      />
    )
  }
  if (!worksAs.canSignIn) {
    return (
      <ConnectorWorksAsLine
        text={t(
          'bots.github.worksAs.appNoGh',
          'Works as orca-bots. It needs gh on {{host}} to open pull requests.',
          values
        )}
      />
    )
  }
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <ConnectorWorksAsLine
        text={t(
          'bots.github.worksAs.app',
          'Works as orca-bots. Run <code>gh auth login</code> on {{host}} to work as yourself.',
          values
        )}
      />
      <CopyTextButton
        text={GH_AUTH_LOGIN}
        label={t('bots.github.worksAs.copy', 'Copy {{text}}', { text: GH_AUTH_LOGIN })}
      />
    </div>
  )
}
