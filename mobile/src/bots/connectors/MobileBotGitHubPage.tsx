// One GitHub org's page in Connectors (or GitHub as a whole until it is linked and installed): the
// desktop's BotGitHubCard with GitHubAccountSettings' default bot. Adding repositories opens GitHub's
// install page in the phone's browser, and the host notices the change itself.
import { saveRemovingMembers } from '../core/bot-sheet-operations'
import { BOT_CONNECTOR_NAMES } from '#shared/bots/create/bot-templates'
import { useRef, useState, type ReactNode } from 'react'
import { Ellipsis, LogIn, Plus, RefreshCw, Unlink } from 'lucide-react-native'
import { botMemberSource, botMembersFrom, gitHubMembersOf, type BotMember } from '#shared/bot-types'
import {
  GITHUB_BOT_MENTION,
  ghSignedOut,
  gitHubLinkedAccounts,
  gitHubUserFor,
  gitHubWorksAsOf,
  type ConnectorGitHubInstallation,
  type ConnectorGitHubState
} from '#shared/connector-bot-github-contract'
import { botMemberAvatarUrl } from '#shared/bots/avatars/bot-member-avatar-url'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { ListRow } from '../../components/list/ListGroup'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { openConnectorLink, GITHUB_LINK_HOSTS } from './connector-link'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import type { TeammateConnection } from './use-teammate-connection'
import type { BotAccessRequests } from '../access/use-bot-access-requests'
import { gitHubSetDefaultBot, gitHubUnlink } from './bot-connector-account-operations'
import { HOST_OFFLINE, slackCall } from './bot-slack-operations'
import {
  ConnectorDefaultBotPage,
  useConnectorPeople,
  useFollowHost
} from './MobileConnectorAccountParts'
import { connectorAccountErrorMessage } from './mobile-connector-account-copy'
import type { PhoneGitHubView } from './use-phone-connector-account'
import { MobileGitHubSignInLine } from './MobileGitHubSignInLine'
import { useMobileGitHubOwnAccount } from './use-mobile-github-own-account'
import { GitHubAccountSection, GitHubRepositoriesSection } from './MobileBotGitHubSections'
import { failToast } from '../../components/feedback/fail-toast'

/** Off this org: the owner saves the bot, a teammate asks the host. */
function RemoveGitHubConfirm(
  props: Pick<
    Parameters<typeof MobileBotGitHubPage>[0],
    'bot' | 'installation' | 'save' | 'setConnection' | 'onBack'
  > & {
    state: ConnectorGitHubState | null
    place: string
    onClose: () => void
    setBusy: (busy: boolean) => void
  }
) {
  const t = useMobileTranslation()
  const { bot, installation, setConnection, state, place } = props
  const teammate = Boolean(bot.shareViewer)
  const removed = [
    ...(bot.github?.removedInstallationIds ?? []),
    ...(installation ? [installation.installationId] : [])
  ]
  // The last org takes GitHub off the bot, as the desktop does.
  const partial =
    installation && state?.installations.some((entry) => !removed.includes(entry.installationId))
  return (
    <ConfirmContent
      title={t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place
      })}
      message={
        partial
          ? t(
              'bots.github.connection.removeOrgNote',
              'People in {{org}} can no longer ask it on GitHub, and its GitHub people there are cleared. The Orca app stays installed there.',
              { org: place }
            )
          : teammate
            ? t(
                'bots.github.connection.removeLastNote',
                'People can no longer ask it on GitHub, and its GitHub people are cleared. Only the owner can bring GitHub back.'
              )
            : t(
                'bots.github.connection.removeNote',
                'People can no longer ask it on GitHub, and its GitHub people are cleared. The Orca app stays installed.'
              )
      }
      confirmLabel={t('bots.github.connection.removeConfirm', 'Remove')}
      destructive
      onCancel={props.onClose}
      onConfirm={() => {
        props.onClose()
        props.setBusy(true)
        void (
          teammate
            ? ((installation &&
                setConnection?.({
                  source: 'github',
                  id: installation.installationId,
                  on: false
                })) ??
              Promise.resolve(false))
            : saveRemovingMembers(
                props.save,
                bot.members.filter(
                  (member) =>
                    botMemberSource(member) === 'github' &&
                    (!partial || member.workspaceId === installation.installationId)
                ),
                partial ? { github: { removedInstallationIds: removed } } : { github: null }
              )
        ).then((saved) => {
          props.setBusy(false)
          if (saved) {
            props.onBack()
          }
        })
      }}
    />
  )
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
  setConnection: TeammateConnection | null
  removeMember: (member: BotMember) => void
  onBack: () => void
  /** `signIn`: the setup opens on GitHub's sign-in with the account picker. */
  onSetUp: (signIn?: boolean) => void
}) {
  const t = useMobileTranslation()
  const { bot, installation, github, hostName, setConnection } = props
  // Signing in, linking and the default bot are the owner's.
  const teammate = Boolean(bot.shareViewer)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuAnchor = useRef(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [pickingDefault, setPickingDefault] = useState<string | null>(null)
  // The installs as they were when GitHub's page opened; followed until they change.
  const [following, setFollowing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const state = github.view.status === 'ready' ? github.view.value : null
  const installs = state ? JSON.stringify(state.installations) : null
  const followOn = following !== null && installs === following
  useFollowHost(followOn, github.refresh)
  const accounts = state ? gitHubLinkedAccounts(state) : []
  const worksAs = gitHubWorksAsOf(state, bot.id)
  const account = state ? gitHubUserFor(state, installation?.installationId) : null
  // A teammate sees the one this org answers as; the rest are the owner's.
  const listed = teammate ? (account ? [account] : []) : accounts
  const picking = accounts.find((entry) => entry.userId === pickingDefault)
  const people = useConnectorPeople({
    bot,
    accessBot: props.accessBot,
    people: installation
      ? gitHubMembersOf(bot.members, installation.installationId)
      : botMembersFrom(bot.members, 'github'),
    owner: account && {
      name: account.login,
      avatarUrl: botMemberAvatarUrl({ id: account.userId, name: account.login, source: 'github' })
    },
    requests: [],
    access: props.access,
    online: props.online,
    removeMember: props.removeMember
  })
  useBackClaim(() => {
    if (!own.dismiss() && !people.dismiss() && !confirmRemove && !picking) {
      props.onBack()
    }
    setConfirmRemove(false)
    setPickingDefault(null)
    return true
  })
  const place = installation?.accountLogin ?? BOT_CONNECTOR_NAMES.github
  const report = (result: { ok: true } | { ok: false; error: string }) => {
    if (!result.ok) {
      failToast(
        props.showToast,
        connectorAccountErrorMessage('github', result.error, hostName, t),
        2400
      )
    }
    return github.refresh()
  }
  const own = useMobileGitHubOwnAccount({
    client: props.client,
    bot,
    state,
    online: props.online,
    banner: props.banner,
    refresh: github.refresh,
    offline: connectorAccountErrorMessage('github', HOST_OFFLINE, hostName, t),
    onUnreachable: () => void report({ ok: false, error: HOST_OFFLINE })
  })
  const addRepositories = () => {
    if (state && installs) {
      setFollowing(installs)
      openConnectorLink(state.installUrl, GITHUB_LINK_HOSTS)
    }
  }

  if (people.overlay) {
    return people.overlay
  }
  if (picking) {
    return (
      <ConnectorDefaultBotPage
        bots={props.hostBots.filter((other) => other.github !== null)}
        current={picking.defaultBotId}
        online={props.online}
        banner={props.banner}
        onBack={() => setPickingDefault(null)}
        onPick={(botId) => {
          setPickingDefault(null)
          const client = props.client
          if (client) {
            void slackCall(
              () =>
                gitHubSetDefaultBot.request(
                  client,
                  { botId, userId: picking.userId },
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
      <RemoveGitHubConfirm
        {...props}
        state={state}
        place={place}
        onClose={() => setConfirmRemove(false)}
        setBusy={setBusy}
      />
    )
  }

  if (own.page) {
    return own.page
  }

  const ready = account !== null && (state?.installations.length ?? 0) > 0
  const unlink = (userId: string) => {
    const client = props.client
    if (!client) {
      return
    }
    void slackCall(
      () => gitHubUnlink.request(client, { userId }, { failWhenDisconnected: true }),
      gitHubUnlink.interpret
    ).then(report)
  }
  // A cloud that links several logins lists them, and signs in again to add or refresh them.
  const signsIn = ready && state?.accounts !== undefined
  const menu = [
    ...own.menu,
    // The org's page has its own Add row.
    ...(state && ready && !installation
      ? [
          {
            label: t('bots.connectors.addGitHubAccess', 'Add repositories or organizations'),
            icon: Plus,
            disabled: !props.online,
            onPress: addRepositories
          }
        ]
      : []),
    ...(signsIn
      ? [
          {
            label: t('bots.github.connection.addAnotherAccount', 'Add another account'),
            icon: Plus,
            disabled: !props.online,
            onPress: () => props.onSetUp(true)
          },
          {
            label: t('bots.github.connection.refresh', 'Refresh'),
            icon: RefreshCw,
            disabled: !props.online,
            onPress: () => props.onSetUp(true)
          }
        ]
      : [])
  ]
  const accountMenu = account
    ? [
        {
          label: t('bots.github.account.reconnect', 'Reconnect'),
          icon: LogIn,
          disabled: !props.online,
          onPress: () => props.onSetUp(true)
        },
        // Several users each have their own Unlink on the page.
        ...(accounts.length === 1
          ? [
              {
                label: t('bots.github.account.unlink', 'Unlink GitHub account'),
                icon: Unlink,
                disabled: !props.online,
                onPress: () => unlink(account.userId)
              }
            ]
          : [])
      ]
    : []
  return (
    <>
      <SheetHeader
        title={BOT_CONNECTOR_NAMES.github}
        subtitle={installation?.accountLogin}
        onBack={{ label: t('bots.connectors.back', 'Back to Connectors'), onPress: props.onBack }}
        trailingButtons={
          !teammate && menu.length + accountMenu.length > 0 ? (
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
      {(worksAs ? ready || own.isConnected : ghSignedOut(state)) ? (
        <MobileGitHubSignInLine worksAs={worksAs} host={hostName} bot={bot.name} />
      ) : null}
      {github.view.status === 'failed' ? (
        <SettingsNote error>
          {connectorAccountErrorMessage('github', github.view.error, hostName, t)}
        </SettingsNote>
      ) : null}
      {own.connectAgain}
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
      {listed.map((entry) => (
        <GitHubAccountSection
          key={entry.userId}
          account={entry}
          hostBots={props.hostBots}
          online={props.online}
          teammate={teammate}
          notInstalled={ready && entry.installations.length === 0}
          onPickDefault={() => setPickingDefault(entry.userId)}
          onUnlink={!teammate && accounts.length > 1 ? () => unlink(entry.userId) : null}
        />
      ))}
      {installation ? (
        <GitHubRepositoriesSection
          installation={installation}
          online={props.online}
          teammate={teammate}
          onAdd={addRepositories}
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
