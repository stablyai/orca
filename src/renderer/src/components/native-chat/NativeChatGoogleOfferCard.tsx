// The Google Connect card: with an account already on the bot's host, use it (the host's default) or
// use another account, through Google's account chooser or a new Google app set up in this chat.
import { useContext } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { connectorDescription } from '../bots/bot-connector-descriptions'
import { BotAppBrandLogo } from '../bots/apps/BotAppBrandLogo'
import { BOT_CONNECTORS } from '../bots/bot-connectors'
import { useConnectorSetup } from '../bots/ConnectorSetupDialogs'
import { botErrorMessage } from '../bots/bot-presentation'
import {
  lastGoogleHostView,
  refreshGoogle,
  useGoogleHost
} from '../bots/google/google-connect-client'
import { tellGoogleConnected } from '../bots/google/google-connected-answer'
import { googleSignInChoices } from '../bots/google/google-account-readiness'
import { GoogleSignInWaiting } from '../bots/google/GoogleSignInWaiting'
import { GoogleSignInFailed } from '../bots/google/GoogleSignInTrouble'
import { GoogleUseAnotherAccountMenu } from '../bots/google/GoogleUseAnotherAccountMenu'
import { startGoogleSetupInChat } from '../bots/google/setup-cards/google-setup-run-store'
import { useGoogleNewApp } from '../bots/google/use-google-new-app'
import { useGoogleSignIn } from '../bots/google/use-google-sign-in'
import { useTurnOnBotGoogle } from '../bots/google/use-turn-on-bot-google'
import { giveBotGoogleAccount, readFreshBot } from '../bots/google/give-bot-google-account'
import type { Bot } from '../../../../shared/bot-types'
import {
  botGoogleAccess,
  botMayUseGoogleAccount
} from '../../../../shared/google/google-bot-accounts'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import {
  callOfferAnswer,
  NativeChatOfferActions,
  useNativeChatOffer
} from './NativeChatOfferActions'
import { googleOfferFace, googleOfferSignedInAnswer } from './google-offer-face'
import { NativeChatBotKickoffContext } from './native-chat-bot-kickoff-view'
import { useNativeChatViewGuard } from './pane/ownership/native-chat-view-memory'
import { useRefocusAfterBusy } from './use-refocus-after-busy'

export function NativeChatGoogleOfferCard({
  bot,
  messageId
}: {
  bot: Bot
  messageId: string
}): React.JSX.Element {
  const t = useTranslate()
  const answering = useNativeChatOffer(bot.id, messageId)
  const chat = useContext(NativeChatBotKickoffContext)
  const setup = useConnectorSetup(bot)
  const turnOn = useTurnOnBotGoogle()
  const signIn = useGoogleSignIn(botTarget(bot), `offer:${messageId}`)
  const view = useGoogleHost(botTarget(bot))
  const google = view.status === 'ready' ? view.google : null
  const face = google ? googleOfferFace(google, bot.google === true) : { kind: 'connect' as const }
  const defaultAccount = face.kind === 'connect' ? null : face.defaultAccount
  const fallback = google?.accounts.find((account) => account.email === defaultAccount)
  const choices = googleSignInChoices(fallback)
  // The account this card connected, when it isn't the default; the bot is told to name it.
  const added = answering.sent?.[0] ?? null
  const access = botGoogleAccess(bot)
  // Only an account the bot can use names the card; one it can't is offered in the menu instead.
  const shown =
    [added, defaultAccount].find((email) => email && botMayUseGoogleAccount(access, email)) ??
    bot.googleAccounts?.[0] ??
    null
  const emails = google?.accounts.map((account) => account.email) ?? []
  // Signed in here, not the bot's yet; on choose the default is the main button instead.
  const others = (google?.accounts ?? [])
    .filter(
      (account) =>
        account.status === 'connected' &&
        !botMayUseGoogleAccount(access, account.email) &&
        !(face.kind === 'choose' && account.email === face.defaultAccount)
    )
    .map((account) => account.email)
  const [granting, setGranting] = useNativeChatViewGuard(`google-offer-grant:${messageId}`, false)
  // A grant takes away or disables the pressed control; the menu, which stays, takes focus after.
  const refocus = useRefocusAfterBusy(granting)

  const turnOnThenTell = async (connected: { email: string }): Promise<void> => {
    const grant = await giveBotGoogleAccount(bot, connected.email, turnOn, readFreshBot, emails)
    if (!grant) {
      return
    }
    refocus.arm()
    // The sign-in can take minutes; compare with the default as it is now, not at the click. A widened
    // grant has just read it again.
    const target = botTarget(bot)
    const latest =
      (grant === 'widened' && lastGoogleHostView(target)) || (await refreshGoogle(target))
    const answer = googleOfferSignedInAnswer(connected.email, {
      added,
      grant,
      defaultAccount: latest.status === 'ready' ? (latest.google.defaultAccount ?? null) : null
    })
    if (!answer) {
      return
    }
    const chosen = [connected.email]
    const again = answer === 'again'
    await tellGoogleConnected(botTarget(bot), {
      // A hidden card answer: the Connected card already shows the account, and the bot reads a fact.
      hidden: () =>
        answering.answer(
          () =>
            callOfferAnswer(bot, 'google.bot.connected', {
              botId: bot.id,
              account: connected.email,
              ...(chat?.sessionId ? { sessionId: chat.sessionId } : {})
            }),
          chosen,
          again
        ),
      // An older host's bot still reads the typed line.
      typed: () => {
        const text = t(
          'components.native-chat.googleOffer.useAccount',
          'Use {{email}} for Google.',
          {
            email: connected.email
          }
        )
        if (again) {
          answering.sendAgain(text, chosen)
        } else {
          answering.send(text, chosen)
        }
      },
      failed: (error) => toast.error(botErrorMessage(error))
    })
  }

  const grantThenTell = (email: string): Promise<void> => {
    setGranting(true)
    return turnOnThenTell({ email }).finally(() => setGranting(false))
  }

  const signInThenTurnOn = async (account?: string): Promise<void> => {
    const connected = await signIn.connect(choices, account)
    if (connected) {
      await grantThenTell(connected.email)
    }
  }

  const { newApp, updateNotice } = useGoogleNewApp(botTarget(bot), signIn, () => {
    void startGoogleSetupInChat(bot, 'chat', { newApp: true }).catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error))
    )
  })

  const waiting = signIn.state.kind === 'waiting'
  const menu = (variant: 'outline' | 'ghost'): React.JSX.Element => (
    <GoogleUseAnotherAccountMenu
      variant={variant}
      accounts={others}
      onUse={(email) => void grantThenTell(email)}
      onSignIn={() => void signInThenTurnOn()}
      onNewApp={newApp}
      disabled={granting}
      triggerRef={refocus.target}
    />
  )
  const footer = waiting ? undefined : face.kind === 'connected' ? (
    face.canAdd ? (
      <NativeChatCardActions start={menu('outline')} />
    ) : undefined
  ) : face.kind === 'choose' ? (
    <NativeChatOfferActions offer={answering} start={menu('ghost')} disabled={granting}>
      {face.reconnect ? (
        <Button
          type="button"
          size="sm"
          className="[overflow-wrap:anywhere]"
          disabled={granting}
          onClick={() => void signInThenTurnOn(face.defaultAccount)}
        >
          {t('components.native-chat.googleOffer.reconnect', 'Reconnect {{email}}', {
            email: face.defaultAccount
          })}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          className="[overflow-wrap:anywhere]"
          disabled={granting}
          onClick={() => void grantThenTell(face.defaultAccount)}
        >
          {t('components.native-chat.googleOffer.use', 'Use {{email}}', {
            email: face.defaultAccount
          })}
        </Button>
      )}
    </NativeChatOfferActions>
  ) : (
    <NativeChatOfferActions offer={answering}>
      <Button type="button" size="sm" onClick={() => setup.start('google')}>
        {t('components.native-chat.connectorOffer.connectService', 'Connect {{service}}', {
          service: 'Google'
        })}
      </Button>
    </NativeChatOfferActions>
  )
  const connector = BOT_CONNECTORS.find((entry) => entry.id === 'google')
  const label = connector?.label
  return (
    <NativeChatCardFrame
      avatar={
        <span className="mt-0.5">
          <BotAppBrandLogo app={connector ?? { id: 'google' }} />
        </span>
      }
      heading={t('components.native-chat.connectorOffer.heading', 'Connect a service')}
      status={
        <span role="status">
          {granting ? (
            t('bots.google.turningOn', 'Turning on…')
          ) : face.kind === 'connected' ? (
            <NativeChatCardStatus tone="success">
              {t('components.native-chat.connectorOffer.connected', 'Connected')}
            </NativeChatCardStatus>
          ) : null}
        </span>
      }
      title={
        face.kind === 'connected' && shown
          ? t('bots.google.account', 'Google · {{email}}', { email: shown })
          : label
      }
      // Busy on the controls, not the status, so Turning on… is still announced.
      footer={footer ? <div aria-busy={granting}>{footer}</div> : undefined}
    >
      {face.kind === 'connected' ? (
        added &&
        defaultAccount &&
        added !== defaultAccount &&
        botMayUseGoogleAccount(access, defaultAccount) ? (
          <p className="text-xs text-muted-foreground">
            {t('components.native-chat.googleOffer.staysDefault', '{{email}} stays the default', {
              email: defaultAccount
            })}
          </p>
        ) : null
      ) : (
        <p className="mt-0.5">{connectorDescription('google')}</p>
      )}
      {signIn.state.kind === 'waiting' ? (
        <div className="mt-2">
          <GoogleSignInWaiting state={signIn.state} onCancel={signIn.cancel} onNewApp={newApp} />
        </div>
      ) : signIn.state.kind === 'failed' ? (
        <GoogleSignInFailed
          className="mt-0.5"
          error={signIn.state.error}
          errorCode={signIn.state.errorCode}
          onNewApp={newApp}
        />
      ) : null}
      {updateNotice ? <div className="mt-1">{updateNotice}</div> : null}
      {setup.dialogs}
    </NativeChatCardFrame>
  )
}
