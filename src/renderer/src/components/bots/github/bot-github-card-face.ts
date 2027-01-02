import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'
import { translate } from '@/i18n/i18n'
import type { BotGitHubView } from '@/lib/bots/connectors/bot-github-state'
import type { ConnectorGitHubInstallation } from '#shared/connector-bot-github-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { signedOutConnectorFace } from '../connectors/orca-cloud-sign-in'
import {
  botGitHubErrorMessage,
  gitHubInstallationLabel,
  gitHubIpAllowListMessage
} from './bot-github-copy'

export type GitHubCardFace = {
  /** The org, or GitHub as a whole until it is linked and installed. */
  place: string
  description: string
  status: BotConnectorStatus | null
  /** Linked and installed; otherwise setup can be finished from the card. */
  ready: boolean
}

/** An org's row: where the app may work there, and who is signed in; `login` null where the bot
 *  doesn't work as them, so that name isn't taken for the bot's. */
export function gitHubInstallationFace(
  installation: ConnectorGitHubInstallation,
  login: string | null
): GitHubCardFace {
  const repos =
    installation.repositories === null
      ? translate('bots.github.allRepositoriesShort', 'all repositories')
      : installation.repositories
          .map((repository) => repository.fullName.split('/').pop() ?? repository.fullName)
          .join(', ')
  return {
    place: installation.accountLogin,
    description: login
      ? translate('bots.github.connection.orgDescription', '{{repos}} · signed in as @{{login}}', {
          repos,
          login
        })
      : repos,
    status: null,
    ready: true
  }
}

/** `asApp`: the bot doesn't work as the linked account, so the header doesn't name it. */
export function gitHubCardFace(
  view: BotGitHubView,
  hostName: string | null,
  asApp = false
): GitHubCardFace {
  return { place: 'GitHub', ...gitHubStateFace(view, hostName, asApp) }
}

function gitHubStateFace(
  view: BotGitHubView,
  hostName: string | null,
  asApp: boolean
): Omit<GitHubCardFace, 'place'> {
  if (view.status === 'loading') {
    return {
      description: translate('bots.github.setup.checking', 'Checking GitHub…'),
      status: {
        label: translate('settings.bots.githubStatus.checking', 'Checking'),
        tone: 'neutral'
      },
      ready: false
    }
  }
  if (view.status === 'failed' && view.error === BOT_SLACK_DESKTOP_ERRORS.signedOut) {
    return { ...signedOutConnectorFace(), ready: false }
  }
  if (view.status !== 'ready') {
    return {
      description: botGitHubErrorMessage(
        view.status === 'off' ? 'github_off' : view.error,
        hostName
      ),
      status: {
        label: translate('settings.bots.githubStatus.unknown', 'Can’t check'),
        tone: 'neutral'
      },
      ready: false
    }
  }
  const { account, installations } = view.github
  if (!account) {
    return {
      description: translate(
        'bots.github.connection.unlinked',
        'Sign in with GitHub to link your GitHub account.'
      ),
      status: {
        label: translate('settings.bots.githubStatus.unlinked', 'Not linked'),
        tone: 'attention'
      },
      ready: false
    }
  }
  if (installations.length === 0) {
    return {
      description: view.github.ipAllowListBlocked
        ? gitHubIpAllowListMessage()
        : translate(
            'bots.github.connection.notInstalled',
            'Signed in as @{{login}}. Install the Orca app on the repositories it may work in.',
            { login: account.login }
          ),
      status: {
        label: view.github.ipAllowListBlocked
          ? translate('settings.bots.githubStatus.ipAllowList', 'Blocked by IP allow list')
          : translate('settings.bots.githubStatus.notInstalled', 'Orca not installed'),
        tone: 'attention'
      },
      ready: false
    }
  }
  const repos = installations.map(gitHubInstallationLabel).join(', ')
  return {
    description: asApp
      ? repos
      : translate('bots.github.connection.description', '{{repos}} · signed in as @{{login}}', {
          repos,
          login: account.login
        }),
    status: null,
    ready: true
  }
}
