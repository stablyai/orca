// A signed-in setup whose bot may not use its account yet: the card that asks the owner to turn it on.
import { botMayUseGoogleAccount } from '#shared/google/google-bot-accounts'
import { GOOGLE_BOT_ACCOUNTS_RUNTIME_CAPABILITY } from '#shared/google/google-connect-types'
import { googleSetupAccount, googleSetupReadyAccount } from '#shared/google/google-setup-blocker'
import { googleSetupLacksAccess } from '#shared/google/google-setup-card-view'
import {
  usePhoneGoogleStatus,
  type PhoneGoogle,
  type PhoneGoogleStatus
} from '../../../../bots/connectors/phone-google-accounts'
import { useBotPanelOpener } from '../../../../bots/items/bot-item-open'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useClientState } from '../../../../query/host-mutation'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import type { MobileNativeChatCardProps } from '../kit/MobileNativeChatCard'
import type { MobileGoogleSetupScope } from './MobileGoogleSetupCardParts'
import { setupSignInPage } from './MobileGoogleSetupConnected'

type GrantCard = Pick<MobileNativeChatCardProps, 'title' | 'text' | 'actions' | 'actionsUnread'>

/** Opens this phone's Turn on for an account already signed in; null where this chat can't. */
function useTurnOn({
  botId,
  run
}: MobileGoogleSetupScope): ((account: string | undefined) => void) | null {
  const opener = useBotPanelOpener(botId)
  return (
    opener &&
    ((account) =>
      opener.open({
        settings: {
          kind: 'google-connect',
          from: { kind: 'list' },
          setupRunId: run.id,
          account,
          setupSignIn: setupSignInPage(run, account)
        }
      }))
  )
}

/** The host's Google while a card shows it: read again on every change of the run and reconnect. */
function useSetupGoogle(scope: MobileGoogleSetupScope, shown: boolean): PhoneGoogle {
  const connected = useClientState(scope.client) === 'connected'
  return usePhoneGoogleStatus(scope.client, scope.hostKey, shown && connected, scope.run.revision)
}

/** What the setup still needs before the bot may use its account: the owner's Turn on, or a sign-in
 *  when that account isn't signed in (`reading` until the host says). Null when it needs neither. */
function grantFor(
  { run, access }: MobileGoogleSetupScope,
  face: 'connect' | 'connected',
  { status, unread }: PhoneGoogle
): { kind: 'sign-in' } | { kind: 'reading' | 'turn-on'; account?: string } | null {
  const accounts = status?.accounts ?? []
  if (face === 'connect') {
    const ready =
      status &&
      googleSetupReadyAccount(run, {
        client: status.client ?? null,
        clientKey: status.clientKey,
        accounts
      })
    return ready && !botMayUseGoogleAccount(access, ready.email)
      ? { kind: 'turn-on', account: ready.email }
      : null
  }
  if (!googleSetupLacksAccess(run, access, status?.accounts ?? null)) {
    return null
  }
  if (!status) {
    // The page Turn on opens reads again, and says so when it can't.
    return { kind: unread ? 'turn-on' : 'reading', account: run.account }
  }
  const account = googleSetupAccount(run, accounts)
  return account && account.status !== 'reconnect'
    ? { kind: 'turn-on', account: account.email }
    : { kind: 'sign-in' }
}

export function useMobileGoogleSetupGrant(
  scope: MobileGoogleSetupScope,
  face: string,
  signIn: (() => void) | null
): { google: PhoneGoogleStatus | null; grantCard: GrantCard | null } {
  const t = useMobileTranslation()
  const signsIn = face === 'connected' || face === 'connect' ? face : null
  const reading = useSetupGoogle(scope, signsIn !== null)
  const google = reading.status
  const turnOn = useTurnOn(scope)
  const keepsAccounts = useRouteCapability(GOOGLE_BOT_ACCOUNTS_RUNTIME_CAPABILITY)
  const grant = signsIn && grantFor(scope, signsIn, reading)
  if (!grant) {
    return { google, grantCard: null }
  }
  const onComputer = t('chat.botCards.google.connect.inOrca', 'In Orca on your computer')
  if (grant.kind === 'sign-in') {
    return {
      google,
      grantCard: {
        title: t('chat.botCards.google.connect.signIn', 'Sign in to Google'),
        text: signIn ? scope.run.account : onComputer,
        actions: [signIn && { label: t('chat.notice.signIn', 'Sign in'), onPress: signIn }]
      }
    }
  }
  const { account } = grant
  const isReading = grant.kind === 'reading'
  // An older host turns every account on, so the card names one only when there is no other.
  const grantsOne = keepsAccounts || (google !== null && (google.accounts?.length ?? 0) <= 1)
  return {
    google,
    grantCard: {
      title: t('bots.google.turnOn.title', 'Turn on Google for {{name}}?', { name: scope.botName }),
      text: !turnOn ? onComputer : grantsOne ? account : null,
      actionsUnread: turnOn !== null && isReading,
      actions: [
        turnOn &&
          !isReading && {
            label: t('bots.google.turnOn.confirm', 'Turn on'),
            onPress: () => turnOn(account)
          }
      ]
    }
  }
}
