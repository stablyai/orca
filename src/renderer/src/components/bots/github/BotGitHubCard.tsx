import React from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { useTranslate } from '@/i18n/use-translate'
import { readBots, setBotConnection, updateBot } from '@/lib/bot-catalog'
import {
  type BotGitHubView,
  readBotGitHub,
  useBotGitHub
} from '@/lib/bots/connectors/bot-github-state'
import { useMaySetBotConnection } from '@/lib/bot-host-status'
import { isSameBot } from '@/lib/bot-hosts'
import { botMemberKey, botMembersFrom, type Bot } from '#shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { gitHubHowToAsk } from './bot-github-copy'
import {
  type ConnectorGitHubInstallation,
  gitHubUserFor,
  gitHubWorksAsOf,
  hasConnectedGitHubAccount
} from '#shared/connector-bot-github-contract'
import { connectorAddAccessLabel } from '../connectors/bot-connectors'
import { useConnectorSetup } from '../connectors/ConnectorSetupDialogs'
import {
  addGitHubAccount,
  openGitHubInstall
} from '@/lib/bots/connectors/bot-github-install-record'
import { connectorBrowserChoices } from '@/lib/bots/connectors/connector-page-browser-policy'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useGitHubWhoCanAsk } from './use-github-who-can-ask'
import { GhSignedOutLine, useGhSignedOutHost } from './GhSignedOutLine'
import type { GitHubWorksAs } from '#shared/connectors/connector-works-as'
import { GitHubWorksAsLine } from './GitHubWorksAsLine'
import { gitHubRowWarning, useGitHubOwnAccount } from './use-github-own-account'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { gitHubCardFace, gitHubInstallationFace, type GitHubCardFace } from './bot-github-card-face'

/** One GitHub row's state and its people, for the row and for Who can ask; `worksAs`: under whose name
 *  the bot works, where its host says; `ghHost`: where it can't as gh is signed out. */
export function useGitHubCard(
  bot: Bot,
  installation: ConnectorGitHubInstallation | undefined
): {
  view: BotGitHubView
  face: GitHubCardFace
  people: BotWhoCanAskService
  worksAs: GitHubWorksAs | undefined
  ghHost: string | null
} {
  const view = useBotGitHub(bot.hostId)
  const login =
    view.status === 'ready' && installation
      ? gitHubUserFor(view.github, installation.installationId)?.login
      : null
  const worksAs = gitHubWorksAsOf(view.status === 'ready' ? view.github : null, bot.id)
  const hostName = useBotHostLabel(bot.hostId)
  const asSomeoneElse =
    worksAs?.kind === 'bot' || worksAs?.kind === 'none' || hasConnectedGitHubAccount(worksAs)
  const face =
    installation && login
      ? gitHubInstallationFace(installation, asSomeoneElse ? null : login)
      : gitHubCardFace(view, hostName, asSomeoneElse)
  const people = useGitHubWhoCanAsk(bot, face.ready, installation?.installationId)
  const signedOutHost = useGhSignedOutHost(bot.hostId, view)
  return { view, face, people, worksAs, ghHost: worksAs ? null : signedOutHost }
}

/**
 * Settings › Bots › Connectors › one GitHub org: where the bot answers there, how to ask it, and its
 * GitHub people there with access. No installation: GitHub as a whole, until it is linked and installed.
 */
export function BotGitHubCard({
  bot,
  installation,
  title,
  defaultOpen
}: {
  bot: Bot
  installation?: ConnectorGitHubInstallation
  /** The row's title from the bot's connector list; see botConnectorTitles. */
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { view, face, people, worksAs, ghHost } = useGitHubCard(bot, installation)
  // Setting GitHub up signs in as the owner.
  const teammate = Boolean(bot.shareViewer)
  const mayRemove = useMaySetBotConnection(bot)

  const readRemoval = () => {
    const current = readBots().find((entry) => isSameBot(entry, bot)) ?? bot
    const before = current.github?.removedInstallationIds ?? []
    const removed = [...before, ...(installation ? [installation.installationId] : [])]
    const latest = readBotGitHub(bot.hostId)
    const ready = latest.status === 'ready' ? latest : view
    const shown = ready.status === 'ready' ? ready.github.installations : []
    // The last org takes GitHub off the bot, as removing GitHub did before orgs had rows.
    const partial =
      Boolean(installation) && shown.some((entry) => !removed.includes(entry.installationId))
    const gone = !current.github || (installation && before.includes(installation.installationId))
    return { gone, members: current.members, removed, partial }
  }

  const remove = async (): Promise<void> => {
    const asked = readRemoval()
    const confirmed = await confirm({
      title: t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place: face.place
      }),
      description:
        installation && asked.partial
          ? t(
              'bots.github.connection.removeOrgNote',
              'People in {{org}} can no longer ask it on GitHub, and its GitHub people there are cleared. The Orca app stays installed there.',
              { org: installation.accountLogin }
            )
          : teammate
            ? t(
                'bots.github.connection.removeLastNote',
                'People can no longer ask it on GitHub, and its GitHub people are cleared. Only the owner can bring GitHub back.'
              )
            : t(
                'bots.github.connection.removeNote',
                'People can no longer ask it on GitHub, and its GitHub people are cleared. The Orca app stays installed.'
              ),
      confirmLabel: t('bots.github.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive',
      ignoresOpeningGesture: 'buttons'
    })
    if (!confirmed) {
      return
    }
    const { gone, members, removed, partial } = readRemoval()
    // Someone removed it meanwhile; saving here could bring GitHub back.
    if (gone) {
      return
    }
    // The other orgs changed meanwhile, so the text shown no longer says what this removes.
    if (asked.partial !== partial) {
      return remove()
    }
    if (teammate) {
      if (installation) {
        const org = { source: 'github' as const, id: installation.installationId, on: false }
        await setBotConnection(bot, org).catch((error: unknown) =>
          toast.error(botErrorMessage(error))
        )
      }
      return
    }
    // Only who leaves: the whole list would let back in people taken off elsewhere meanwhile.
    const gitHubPeople = botMembersFrom(members, 'github')
    await updateBot(
      bot,
      partial
        ? {
            github: { removedInstallationIds: removed },
            removeMembers: gitHubPeople
              .filter((member) => member.workspaceId === installation?.installationId)
              .map(botMemberKey)
          }
        : {
            github: null,
            // Each person once, for every org: a row per org can pass the host's limit on keys.
            removeMembers: [...new Set(gitHubPeople.map((member) => member.id))].map((id) => ({
              id,
              source: 'github'
            }))
          }
    ).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }

  const installUrl = view.status === 'ready' ? view.github.installUrl : null
  // GitHub's install page, through the same setup as Add connector.
  const addAccess = useConnectorSetup(bot)
  const notReady = view.status === 'ready' && !face.ready && !teammate
  // A cloud that links several logins lists them; a paired web client can't start a sign-in.
  const signsIn =
    !teammate &&
    face.ready &&
    view.status === 'ready' &&
    !!view.github.accounts &&
    !isPairedWebClientWindow()
  const own = useGitHubOwnAccount(bot, view)
  return (
    <BotConnectorRow
      connector={{ id: 'github', Icon: GitHubIcon }}
      name={title ?? 'GitHub'}
      description={face.description}
      status={face.status ?? gitHubRowWarning(ghHost, worksAs)}
      lead={
        worksAs && (face.ready || own.isConnected) ? (
          <GitHubWorksAsLine bot={bot} worksAs={worksAs} onConnect={own.connect} />
        ) : ghHost ? (
          <GhSignedOutLine host={ghHost} />
        ) : null
      }
      checking={view.status === 'loading'}
      fix={
        notReady
          ? {
              label: t('bots.github.connection.finishSetup', 'Finish setup'),
              onClick: () => openGitHubInstall(bot)
            }
          : null
      }
      bot={bot}
      howToAsk={gitHubHowToAsk(bot)}
      extra={own.menu}
      people={people}
      defaultOpen={defaultOpen}
      add={
        face.ready && installUrl && !teammate
          ? {
              label: connectorAddAccessLabel('github'),
              bot,
              service: 'GitHub',
              choices: connectorBrowserChoices('loopback', {
                hostId: bot.hostId,
                pairedFallback: true
              }),
              onChoose: (destination) => addAccess.start('github', { destination })
            }
          : null
      }
      addAccount={
        signsIn
          ? {
              label: t('bots.github.connection.addAccount', 'Add another GitHub account'),
              onClick: () => addGitHubAccount(bot)
            }
          : null
      }
      update={
        signsIn
          ? {
              label: t('bots.github.connection.refresh', 'Refresh'),
              onClick: () => addGitHubAccount(bot)
            }
          : null
      }
      remove={
        !mayRemove || (teammate && !installation)
          ? undefined
          : {
              label: t('bots.connector.removeFrom', 'Remove from {{place}}…', {
                place: face.place
              }),
              onSelect: () => void remove()
            }
      }
    >
      {own.dialog}
    </BotConnectorRow>
  )
}
