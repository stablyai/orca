// How a company's row reads: from the cloud's answer, or what was saved here until it comes.
import { translate } from '@/i18n/i18n'
import type { BotTeamsView } from '@/lib/bots/connectors/bot-teams-state'
import type { Bot, BotTeamsLink } from '#shared/bot-types'
import type { ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'
import { signedOutConnectorFace } from '../connectors/orca-cloud-sign-in'
import { botTeamsErrorMessage, teamsNeedsOwnerNote } from './bot-teams-copy'
import { teamsOwnerCounts } from './teams-setup-step'

type TeamsCardFace = {
  description: string
  status: BotConnectorStatus | null
  /** The row's own button. */
  next: 'finish' | 'retry' | null
  /** What its page says, over the button that opens the setup, while something is left to do. */
  problem: string | null
  /** What the bot's owner has to do there; without it nobody gets an answer. */
  ownerNote: string | null
  needsOwner: boolean
  /** Teams is surely on and the company is there: without it a row offers Disconnect alone. */
  ready: boolean
  /** It is in the company's Teams, so people can be let in and can ask. */
  reachable: boolean
  company: ConnectorBotTeamsCompany
}

export function teamsCardFace(
  bot: Pick<Bot, 'name' | 'shareViewer'>,
  link: BotTeamsLink,
  view: BotTeamsView,
  hostName: string | null
): TeamsCardFace {
  const live =
    view.status === 'ready'
      ? view.companies.find((company) => company.companyId === link.companyId)
      : undefined
  const company = live ?? link
  const { name } = bot
  const ready = live !== undefined
  const face = (
    said: Partial<Omit<TeamsCardFace, 'company' | 'needsOwner' | 'ownerNote' | 'ready'>>
  ): TeamsCardFace => ({
    description: '',
    status: null,
    problem: null,
    ownerNote:
      live?.needsOwner && teamsOwnerCounts(live.state, bot) ? teamsNeedsOwnerNote(bot).short : null,
    ...said,
    next: ready || said.next === 'retry' ? (said.next ?? null) : null,
    reachable: ready && said.reachable === true,
    needsOwner: said.next === 'finish' || said.status?.tone === 'attention',
    ready,
    company
  })
  const attention: BotConnectorStatus = {
    label: translate('bots.teams.status.attention', 'Needs attention'),
    tone: 'attention',
    listOnly: true
  }
  if (view.status === 'off') {
    return face({ status: attention, problem: botTeamsErrorMessage('teams_off', hostName) })
  }
  if (view.status === 'failed') {
    return view.error === BOT_SLACK_DESKTOP_ERRORS.signedOut
      ? face(signedOutConnectorFace())
      : cannotCheck(botTeamsErrorMessage(view.error, hostName))
  }
  function cannotCheck(description: string): TeamsCardFace {
    return face({
      description,
      status: {
        label: translate('settings.bots.slackStatus.unknown', 'Can’t check'),
        tone: 'neutral'
      },
      next: 'retry'
    })
  }
  const stopped = translate(
    'bots.teams.connection.stopped',
    '{{name}} can’t answer in Teams right now.',
    { name }
  )
  // Saved here, but the cloud no longer lists it.
  if (view.status === 'ready' && !live) {
    return face({ status: attention, problem: stopped })
  }
  switch (company.state) {
    case 'installed':
      if (live?.needsOwner) {
        // Not a teammate's to act on, so it asks nothing of them in their lists.
        return face({
          status: bot.shareViewer ? { ...attention, tone: 'neutral' } : attention,
          next: bot.shareViewer ? null : 'finish',
          reachable: true
        })
      }
      return face({
        description: bot.shareViewer
          ? translate('bots.teams.connection.connected', 'connected')
          : translate('bots.teams.connection.connectedByYou', 'connected by you'),
        reachable: true
      })
    case 'consent':
    case 'review':
    case 'upload':
      return face({
        status: {
          label: translate('bots.teams.status.waitingAdmin', 'Waiting for admin'),
          tone: 'neutral',
          listOnly: true
        },
        problem: translate(
          'bots.teams.connection.waitingAdmin',
          'An admin of the company has to act before {{name}} can answer in Teams.',
          { name }
        )
      })
    case 'making':
      return face({
        status: {
          label: translate('bots.teams.status.making', 'Setting up'),
          tone: 'neutral',
          listOnly: true
        },
        problem: translate('bots.teams.making', 'Making {{name}} in Teams…', { name })
      })
    case 'allowed':
      return face({
        next: 'finish',
        problem: translate(
          'bots.teams.allowed.signInUnnamed',
          'Your company allows Orca. Sign in once more to make {{name}}.',
          { name }
        )
      })
    case 'published':
      return face({
        next: 'finish',
        problem: translate(
          'bots.teams.published.add',
          '{{name}} is published. Add it to a team, or write to it directly.',
          { name }
        ),
        reachable: true
      })
    case 'blocked':
    case 'declined':
    case 'broken':
    case 'failed':
      return face({ status: attention, problem: stopped })
    case 'unknown':
      return cannotCheck(
        translate('bots.teams.unknown', 'Orca can’t check {{name}} in Teams.', { name })
      )
  }
}
