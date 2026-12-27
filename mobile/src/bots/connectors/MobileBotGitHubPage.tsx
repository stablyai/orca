// One GitHub org's page in Connectors (or GitHub as a whole until it is linked and installed): the
// desktop's BotGitHubCard with GitHubAccountSettings' default bot. Adding repositories opens GitHub's
// install page in the phone's browser, and the host notices the change itself.
import { saveRemovingMembers } from '../core/bot-sheet-operations'
import { BOT_CONNECTOR_NAMES } from '../../../../src/shared/bots/create/bot-templates'
import { useRef, useState, type ReactNode } from 'react'
import { Ellipsis, LogIn, Plus, RefreshCw, Unlink } from 'lucide-react-native'
import {
  botMemberSource,
  botMembersFrom,
  gitHubMembersOf,
  type BotMember
} from '../../../../src/shared/bot-types'
import {
  GITHUB_BOT_MENTION,
  ghSignedOut,
  gitHubLinkedAccounts,
  type ConnectorGitHubInstallation,
  type ConnectorGitHubState
} from '../../../../src/shared/connector-bot-github-contract'
import type { BotUpdateParams } from '../../../../src/shared/rpc-contract/bots-params'
import { ListRow } from '../../components/list/ListGroup'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { openConnectorLink, GITHUB_LINK_HOSTS } from './connector-link'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import { useTeammateConnection } from './use-teammate-connection'
import type { BotAccessRequests } from '../access/use-bot-access-requests'
import { gitHubSetDefaultBot, gitHubUnlink } from './bot-connector-account-operations'
import { slackCall } from './bot-slack-operations'
import {
  ConnectorDefaultBotPage,
  useConnectorPeople,
  useFollowHost
} from './MobileConnectorAccountParts'
import { connectorAccountErrorMessage } from './mobile-connector-account-copy'
import type { PhoneGitHubView } from './use-phone-connector-account'
import { MobileGhSignedOutLine } from './MobileGhSignedOutLine'
import { GitHubAccountSection, GitHubRepositoriesSection } from './MobileBotGitHubSections'

/** The owner's ways to give GitHub more: another org, or a linked login added or refreshed. */
function accessMenu(props: {
  state: ConnectorGitHubState
  installation: ConnectorGitHubInstallation | null
  disabled: boolean
  addRepositories: () => void
  signIn: () => void
  t: Translate
}) {
  const { state, disabled, signIn, t } = props
  const add = {
    label: t('bots.connectors.addGitHubAccess', 'Add repositories or organizations'),
    icon: Plus,
    disabled,
    onPress: props.addRepositories
  }
  const logins = [
    {
      label: t('bots.github.connection.addAnotherAccount', 'Add another account'),
      icon: Plus,
      disabled,
      onPress: signIn
    },
    {
      label: t('bots.github.connection.refresh', 'Refresh'),
      icon: RefreshCw,
      disabled,
      onPress: signIn
    }
  ]
  return [
    // The org's page has its own Add row.
    ...(props.installation ? [] : [add]),
    // A cloud that links several logins lists them, and signs in again to add or refresh them.
    ...(state.accounts ? logins : [])
  ]
}

export function MobileBotGitHubPage(props: {
  client: RpcClient | null
  bot: PhoneBot
  accessBot: Parameters<typeof useConnectorPeople>[0]['accessBot']
  /** None: GitHub as a whole, until it is linked and installed. */
  installation: ConnectorGitHubInstallation | null
  github: { view: PhoneGitHubView; refresh: () => Promise<void> }
  hostBots: readonly PhoneBot[]
  access: BotAccessRequests | null
  hostName: string
  online: boolean
  banner: ReactNode
  showToast: (message: string, durationMs?: number) => void
  save: (updates: BotUpdateParams['updates']) => Promise<boolean>
  removeMember: (member: BotMember) => void
  onBack: () => void
  /** `signIn`: the setup opens on GitHub's sign-in with the account picker. */
  onSetUp: (signIn?: boolean) => void
}) {
  const t = useMobileTranslation()
  const { bot, installation, github, hostName } = props
  // Signing in, linking and the default bot are the owner's.
  const teammate = Boolean(bot.shareViewer)
  const setConnection = useTeammateConnection(props)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuAnchor = useRef(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [pickingDefault, setPickingDefault] = useState(false)
  // The installs as they were when GitHub's page opened; followed until they change.
  const [following, setFollowing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const state = github.view.status === 'ready' ? github.view.value : null
  const installs = state ? JSON.stringify(state.installations) : null
  const followOn = following !== null && installs === following
  useFollowHost(followOn, github.refresh)
  // The linked user who sees this org, as the desktop's gitHubLoginFor; else the first.
  const accounts = state ? gitHubLinkedAccounts(state) : []
  const account =
    accounts.find(
      (entry) => installation && entry.installations.includes(installation.installationId)
    ) ??
    accounts[0] ??
    null
  const people = useConnectorPeople({
    bot,
    accessBot: props.accessBot,
    people: installation
      ? gitHubMembersOf(bot.members, installation.installationId)
      : botMembersFrom(bot.members, 'github'),
    requests: [],
    access: props.access,
    online: props.online,
    removeMember: props.removeMember
  })
  useBackClaim(() => {
    if (!people.dismiss() && !confirmRemove && !pickingDefault) {
      props.onBack()
    }
    setConfirmRemove(false)
    setPickingDefault(false)
    return true
  })
  const place = installation?.accountLogin ?? BOT_CONNECTOR_NAMES.github
  const report = (result: { ok: true } | { ok: false; error: string }) => {
    if (!result.ok) {
      props.showToast(connectorAccountErrorMessage('github', result.error, hostName, t), 2400)
    }
    return github.refresh()
  }
  const addRepositories = () => {
    if (state && installs) {
      setFollowing(installs)
      openConnectorLink(state.installUrl, GITHUB_LINK_HOSTS)
    }
  }

  if (people.overlay) {
    return people.overlay
  }
  if (pickingDefault && account) {
    return (
      <ConnectorDefaultBotPage
        bots={props.hostBots.filter((other) => other.github !== null)}
        current={account.defaultBotId}
        online={props.online}
        banner={props.banner}
        onBack={() => setPickingDefault(false)}
        onPick={(botId) => {
          setPickingDefault(false)
          const client = props.client
          if (client) {
            void slackCall(
              () =>
                gitHubSetDefaultBot.request(
                  client,
                  { botId, userId: account.userId },
                  { failWhenDisconnected: true }
                ),
              gitHubSetDefaultBot.interpret
            ).then(report)
          }
        }}
      />
    )
  }
  if (confirmRemove) {
    return (
      <ConfirmContent
        title={t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
          name: bot.name,
          place
        })}
        message={t(
          'bots.github.connection.removeNote',
          'People can no longer ask it on GitHub, and its GitHub people are cleared. The Orca app stays installed.'
        )}
        confirmLabel={t('bots.github.connection.removeConfirm', 'Remove')}
        destructive
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false)
          const removed = [
            ...(bot.github?.removedInstallationIds ?? []),
            ...(installation ? [installation.installationId] : [])
          ]
          const left = (state?.installations ?? []).filter(
            (entry) => !removed.includes(entry.installationId)
          )
          setBusy(true)
          // The last org takes GitHub off the bot, as the desktop does.
          const partial = installation && left.length > 0
          void (
            (installation &&
              setConnection?.({ source: 'github', id: installation.installationId, on: false })) ||
            saveRemovingMembers(
              props.save,
              bot.members.filter(
                (member) =>
                  botMemberSource(member) === 'github' &&
                  (!partial || member.workspaceId === installation.installationId)
              ),
              partial ? { github: { removedInstallationIds: removed } } : { github: null }
            )
          ).then((saved) => {
            setBusy(false)
            if (saved) {
              props.onBack()
            }
          })
        }}
      />
    )
  }

  const ready = account !== null && (state?.installations.length ?? 0) > 0
  /** `reconnect`: a wrong user is fixed by signing in again as the right one, as the desktop's Reconnect. */
  const unlink = (userId: string, reconnect: boolean) => {
    const client = props.client
    if (!client) {
      return
    }
    void slackCall(
      () => gitHubUnlink.request(client, { userId }, { failWhenDisconnected: true }),
      gitHubUnlink.interpret
    ).then((result) => {
      // The sign-in opens before the refresh, which may drop this org's page.
      if (result.ok && reconnect) {
        props.onSetUp(true)
      }
      return report(result)
    })
  }
  const menu =
    state && ready && !teammate
      ? accessMenu({
          state,
          installation,
          disabled: !props.online,
          addRepositories,
          signIn: () => props.onSetUp(true),
          t
        })
      : []
  const accountMenu =
    account && !teammate
      ? [
          {
            label: t('bots.github.account.reconnect', 'Reconnect'),
            icon: LogIn,
            disabled: !props.online,
            onPress: () => unlink(account.userId, true)
          },
          {
            label: t('bots.github.account.unlink', 'Unlink GitHub account'),
            icon: Unlink,
            disabled: !props.online,
            onPress: () => unlink(account.userId, false)
          }
        ]
      : []
  return (
    <>
      <SheetHeader
        title={BOT_CONNECTOR_NAMES.github}
        subtitle={installation?.accountLogin}
        onBack={{ label: t('bots.connectors.back', 'Back to Connectors'), onPress: props.onBack }}
        trailingButtons={
          menu.length + accountMenu.length > 0 ? (
            <NavBarButton
              ref={menuAnchor}
              icon={Ellipsis}
              accessibilityLabel={t('bots.connector.actions', '{{name}} actions', {
                name: BOT_CONNECTOR_NAMES.github
              })}
              onPress={() => setMenuOpen(true)}
            />
          ) : undefined
        }
      />
      {props.banner}
      <SettingsNote>
        {t(
          'bots.github.howToAskPlain',
          'Mention {{mention}} {{handle}} … on an issue or pull request.',
          { mention: GITHUB_BOT_MENTION, handle: bot.folder }
        )}
      </SettingsNote>
      {ghSignedOut(state) ? <MobileGhSignedOutLine host={hostName} /> : null}
      {github.view.status === 'failed' ? (
        <SettingsNote error>
          {connectorAccountErrorMessage('github', github.view.error, hostName, t)}
        </SettingsNote>
      ) : null}
      {state && !ready && !teammate ? (
        <SettingsSection>
          <ListRow
            title={t('bots.github.connection.finishSetup', 'Finish setup')}
            value={
              account
                ? t('settings.bots.githubStatus.notInstalled', 'Orca not installed')
                : t('settings.bots.githubStatus.unlinked', 'Not linked')
            }
            navigates
            disabled={!props.online}
            onPress={props.onSetUp}
          />
        </SettingsSection>
      ) : null}
      {account ? (
        <GitHubAccountSection
          account={account}
          hostBots={props.hostBots}
          online={props.online}
          onPickDefault={teammate ? undefined : () => setPickingDefault(true)}
        />
      ) : null}
      {installation ? (
        <GitHubRepositoriesSection
          installation={installation}
          online={props.online}
          onAdd={teammate ? undefined : addRepositories}
        />
      ) : null}
      {followOn ? (
        <SettingsNote>
          {t('bots.github.checkingInstalls', 'Checking GitHub for changes…')}
        </SettingsNote>
      ) : null}
      {people.section}
      {bot.github && (!teammate || (installation && setConnection)) ? (
        <SettingsSection>
          <ListRow
            title={t('bots.connector.removeFrom', 'Remove from {{place}}…', { place })}
            destructive
            disabled={!props.online || busy}
            accessibilityRole="button"
            onPress={() => setConfirmRemove(true)}
          />
        </SettingsSection>
      ) : null}
      <PullDownMenu
        visible={menuOpen}
        anchorRef={menuAnchor}
        onClose={() => setMenuOpen(false)}
        groups={[[...menu, ...accountMenu]]}
      />
    </>
  )
}
