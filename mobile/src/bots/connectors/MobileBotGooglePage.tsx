// Google's page in Connectors: the desktop's BotGoogleCard with GoogleAccountSettings' readiness, default,
// Share setup and Disconnect, each account on its own page. Each fix runs here; Allow again, Reconnect and
// Add another Google account open Google's sign-in page (MobileBotGoogleSignIn).
import { BOT_CONNECTOR_NAMES } from '../../../../src/shared/bots/bot-templates'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { ArrowUpRight, Ellipsis, Plus, Share } from 'lucide-react-native'
import {
  GOOGLE_CHOICE_SERVICES,
  GOOGLE_SERVICE_CHOICES
} from '../../../../src/shared/google/google-scopes'
import { ListRow as OldListRow } from '../../components/list/ListGroup'
import { IconButton } from '../../ui/components/IconButton'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Menu } from '../../ui/components/Menu'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { PhoneBot } from '../host-bots-operations'
import type { GoogleSignInAsk } from './connector-pages'
import { googleBotSet } from './bot-connector-account-operations'
import {
  GoogleReadinessGroup,
  googleProblemCount,
  type GoogleAccount
} from './MobileGoogleReadinessGroup'
import {
  GoogleDisconnectConfirm,
  useGoogleAccountCalls,
  type PhoneGoogle
} from './phone-google-accounts'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'

/** What a new account asks for: what this one has, as the desktop's Add another Google account. */
function accountChoices(account: GoogleAccount) {
  const choices = GOOGLE_SERVICE_CHOICES.filter((choice) =>
    GOOGLE_CHOICE_SERVICES[choice].some((service) =>
      account.services.some((entry) => entry.service === service)
    )
  )
  return choices.length > 0 ? choices : undefined
}

export function MobileBotGooglePage(props: {
  client: RpcClient | null
  bot: PhoneBot
  google: PhoneGoogle
  hostName: string
  online: boolean
  banner: ReactNode
  showToast: (message: string, durationMs?: number) => void
  onBack: () => void
  /** No account signed in: Connect Google, as Add a connector starts it. */
  onConnect: () => void
  /** The account whose page opens first. */
  account?: string
  /** Google's sign-in; `account`: the account page to come back to. */
  onSignIn: (ask: GoogleSignInAsk, account?: string) => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { bot, google, hostName } = props
  // An older host signs Google in only itself, so its pages say so instead.
  const signsIn = useRouteCapability(BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [disconnecting, setDisconnecting] = useState<{ email: string; revoke: boolean } | null>(
    null
  )
  const [openAccount, setOpenAccount] = useState<string | null>(props.account ?? null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuAnchor = useRef(null)
  const [busy, setBusy] = useState(false)
  const accounts = google.status?.accounts ?? []
  // Gone once it's disconnected, which shows the main page again.
  const opened = accounts.find((account) => account.email === openAccount)
  useBackClaim(() => {
    if (confirmRemove || disconnecting) {
      setConfirmRemove(false)
      setDisconnecting(null)
    } else if (opened) {
      setOpenAccount(null)
    } else {
      props.onBack()
    }
    return true
  })
  // Absent from a host too old to keep a default, where the accounts show as before.
  const defaultAccount = google.status?.defaultAccount
  const failed = () => props.showToast(t('bots.errors.generic', 'Something went wrong. Try again.'))
  const { makeDefault, shareSetup } = useGoogleAccountCalls(props.client, google, (message) =>
    message ? props.showToast(message) : failed()
  )
  // Turn on opens Google Cloud in the browser; back here, Google is asked again rather than the last check.
  const turningOn = accounts.some((account) =>
    account.services.some((entry) => entry.state === 'api-disabled')
  )
  const { refresh } = google
  useEffect(() => {
    if (!turningOn) {
      return
    }
    const back = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refresh(true)
      }
    })
    return () => back.remove()
  }, [turningOn, refresh])

  // An account's page slides in over Google's.
  const levelNode = (): ReactNode => {
    if (disconnecting) {
      return (
        <GoogleDisconnectConfirm
          client={props.client}
          google={google}
          {...disconnecting}
          onClose={() => setDisconnecting(null)}
          onConfirmed={() => setOpenAccount(null)}
          failed={failed}
        />
      )
    }
    if (confirmRemove) {
      return (
        <ConfirmContent
          title={t('bots.google.bot.removeTitle', 'Remove Google from {{name}}?', {
            name: bot.name
          })}
          message={t(
            'bots.google.bot.removeNoteOnHost',
            '{{name}} can no longer use your Gmail, Calendar and Drive. Google stays connected on {{host}}.',
            { name: bot.name, host: hostName }
          )}
          confirmLabel={t('bots.google.bot.removeConfirm', 'Remove')}
          destructive
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => {
            setConfirmRemove(false)
            const client = props.client
            if (!client) {
              return
            }
            setBusy(true)
            void googleBotSet
              .request(client, { botId: bot.id, on: false }, { failWhenDisconnected: true })
              .then((reply) => googleBotSet.interpret(reply))
              .then(() => props.onBack(), failed)
              .finally(() => setBusy(false))
          }}
        />
      )
    }

    const several = accounts.length > 1
    // The account the bot uses: the host's default, or the only one; its readiness is the page's.
    // With several, a host whose saved default it can't read says null: the person picks one first.
    const shown =
      accounts.find((account) => account.email === defaultAccount) ??
      (several && defaultAccount === null ? undefined : accounts[0])
    const problemCount = (account: GoogleAccount) => googleProblemCount(account, t)
    const servicesGroup = (account: GoogleAccount, first: boolean) =>
      account.status === 'reconnect' ? null : (
        <GoogleReadinessGroup
          account={account}
          google={google}
          botName={first ? null : bot.name}
          hostName={hostName}
          online={props.online}
          first={first}
          showToast={props.showToast}
          onAllowAgain={
            signsIn
              ? () => props.onSignIn({ account: account.email }, first ? account.email : undefined)
              : null
          }
        />
      )
    const ended = signsIn
      ? t('bots.google.headline.ended', 'Google access ended.')
      : t('bots.google.headline.endedOnHost', 'Google access ended. Sign in again on {{host}}.', {
          host: hostName
        })
    // Google's own reason, when it gave one, follows Orca's sentence.
    const endedText = (account: GoogleAccount) =>
      account.googleError ? `${ended}\n${account.googleError}` : ended
    // An ended sign-in's one fix, in the slot its services had.
    const reconnectGroup = (account: GoogleAccount, back: string | undefined) =>
      signsIn ? (
        // Old row: Reconnect is a link, which the Paper row can't say.
        <SettingsSection>
          <OldListRow
            leading={<Icon icon={ArrowUpRight} size={20} color={colors.brandText} />}
            accent
            title={t('bots.google.reconnect', 'Reconnect')}
            accessibilityRole="link"
            disabled={!props.online}
            onPress={() => props.onSignIn({ account: account.email }, back)}
          />
        </SettingsSection>
      ) : null
    if (opened) {
      const canSetDefault =
        several && defaultAccount !== undefined && opened.email !== defaultAccount
      return (
        <>
          <SheetHeader
            title={t('bots.connect.account', 'Account')}
            subtitle={opened.email}
            onBack={{
              label: t('bots.connectors.backShort', 'Back'),
              onPress: () => setOpenAccount(null)
            }}
          />
          {props.banner}
          {opened.status === 'reconnect' ? (
            <>
              <SettingsNote>{endedText(opened)}</SettingsNote>
              {reconnectGroup(opened, opened.email)}
            </>
          ) : opened === shown ? null : (
            servicesGroup(opened, true)
          )}
          {canSetDefault ? (
            <ListSection
              first={opened === shown && opened.status !== 'reconnect'}
              className="-mx-4"
            >
              <ListRow
                title={t('bots.google.setDefault', 'Set as default')}
                tone="action"
                disabled={!props.online}
                onPress={() => {
                  makeDefault(opened.email)
                  setOpenAccount(null)
                }}
              />
            </ListSection>
          ) : null}
          <ListSection
            first={opened === shown && opened.status !== 'reconnect' && !canSetDefault}
            className="-mx-4"
          >
            {[false, true].map((revoke) => (
              <ListRow
                key={String(revoke)}
                title={
                  revoke
                    ? t('bots.google.disconnect.revoke', 'Remove and revoke at Google')
                    : t('bots.google.disconnect.removeFromHost', 'Remove from {{host}}', {
                        host: hostName
                      })
                }
                tone="destructive"
                disabled={!props.online}
                onPress={() => setDisconnecting({ email: opened.email, revoke })}
              />
            ))}
          </ListSection>
        </>
      )
    }

    const shownProblems = shown ? problemCount(shown) : 0
    const status = !shown
      ? several
        ? t('bots.google.headline.noDefault', 'Choose a default account')
        : null
      : shown.status === 'reconnect'
        ? endedText(shown)
        : shownProblems === 0
          ? t('bots.google.headline.connected', 'Google is connected')
          : shownProblems === 1
            ? t('bots.google.headline.toFixOne', 'Almost there: 1 thing to fix')
            : t('bots.google.headline.toFix', 'Almost there: {{count}} things to fix', {
                count: shownProblems
              })
    const accountLine = (account: GoogleAccount): string | undefined => {
      if (account === shown) {
        return undefined
      }
      if (account.status === 'reconnect') {
        return t('bots.google.row.signedOut', 'Signed out by Google')
      }
      const count = problemCount(account)
      return count === 0
        ? undefined
        : count === 1
          ? t('bots.google.headline.toFixOne', 'Almost there: 1 thing to fix')
          : t('bots.google.headline.toFix', 'Almost there: {{count}} things to fix', { count })
    }
    // A host too old to keep a default can't take a second account.
    const canAdd = signsIn && accounts.length > 0 && defaultAccount !== undefined
    const menu = [
      ...(canAdd
        ? [
            {
              label: t('bots.google.addAccount', 'Add another account'),
              icon: Plus,
              disabled: !props.online,
              onPress: () =>
                props.onSignIn(shown ? { services: accountChoices(shown) } : {}, undefined)
            }
          ]
        : []),
      ...(google.status?.client
        ? [
            {
              label: t('bots.google.shareButton', 'Share setup'),
              icon: Share,
              disabled: !props.online,
              closeBeforePress: true,
              onPress: shareSetup
            }
          ]
        : [])
    ]
    return (
      <>
        <SheetHeader
          title={BOT_CONNECTOR_NAMES.google}
          subtitle={shown?.email}
          onBack={{ label: t('bots.connectors.back', 'Back to Connectors'), onPress: props.onBack }}
          trailingButtons={
            menu.length > 0 ? (
              <View ref={menuAnchor} collapsable={false}>
                <IconButton
                  icon={Ellipsis}
                  accessibilityLabel={t('bots.connector.actions', '{{name}} actions', {
                    name: BOT_CONNECTOR_NAMES.google
                  })}
                  onPress={() => setMenuOpen(true)}
                />
              </View>
            ) : undefined
          }
        />
        {props.banner}
        {google.status && accounts.length === 0 ? (
          <>
            <SettingsNote>
              {t('bots.google.bot.signedOutOnHost', 'Not connected on {{host}}', {
                host: hostName
              })}
            </SettingsNote>
            <ListSection className="-mx-4">
              <ListRow
                title={t('bots.google.connect', 'Connect Google')}
                navigates
                disabled={!props.online}
                onPress={props.onConnect}
              />
            </ListSection>
          </>
        ) : null}
        {status ? <SettingsNote>{status}</SettingsNote> : null}
        {shown
          ? shown.status === 'reconnect'
            ? reconnectGroup(shown, undefined)
            : servicesGroup(shown, false)
          : null}
        {accounts.length > 0 ? (
          <ListSection
            header={
              several ? t('bots.google.accounts', 'Accounts') : t('bots.connect.account', 'Account')
            }
            className="-mx-4"
          >
            {accounts.map((account) => (
              <ListRow
                key={account.email}
                title={account.email}
                subtitle={accountLine(account)}
                subtitleLines={2}
                value={
                  several && account.email === defaultAccount
                    ? t('bots.google.defaultBadge', 'Default')
                    : undefined
                }
                navigates
                onPress={() => setOpenAccount(account.email)}
              />
            ))}
          </ListSection>
        ) : null}
        <ListSection className="-mx-4">
          <ListRow
            title={t('bots.google.bot.removeFrom', 'Remove Google from {{name}}…', {
              name: bot.name
            })}
            tone="destructive"
            disabled={!props.online || busy}
            onPress={() => setConfirmRemove(true)}
          />
        </ListSection>
        <Menu
          visible={menuOpen}
          anchorRef={menuAnchor}
          onClose={() => setMenuOpen(false)}
          groups={[menu]}
        />
      </>
    )
  }
  return (
    <PushLevels level={opened ? `account:${opened.email}` : 'accounts'} depth={opened ? 1 : 0}>
      {levelNode()}
    </PushLevels>
  )
}
