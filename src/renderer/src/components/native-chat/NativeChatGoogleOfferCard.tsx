// The Google Connect card: with an account already on the bot's host, use it (the host's default) or
// use another account, through Google's account chooser or a new Google app set up in this chat.
import { useContext } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { connectorDescription } from '../bots/connectors/bot-connector-descriptions'
import { BotAppBrandLogo } from '../bots/apps/BotAppBrandLogo'
import { BOT_CONNECTORS } from '../bots/connectors/bot-connectors'
import { useConnectorSetup } from '../bots/connectors/ConnectorSetupDialogs'
import { useGoogleHost } from '../bots/google/google-connect-client'
import { googleSignInChoices } from '../bots/google/google-account-readiness'
import { GoogleSignInWaiting } from '../bots/google/GoogleSignInWaiting'
import { GoogleSignInFailed } from '../bots/google/GoogleSignInTrouble'
import { GoogleUseAnotherAccountMenu } from '../bots/google/GoogleUseAnotherAccountMenu'
import { startGoogleSetupInChat } from '../bots/google/setup-cards/google-setup-run-store'
import { useGoogleNewApp } from '../bots/google/use-google-new-app'
import { useGoogleSignIn } from '../bots/google/use-google-sign-in'
import { useTurnOnBotGoogle } from '../bots/google/use-turn-on-bot-google'
import type { Bot } from '#shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import {
  NativeChatOfferActions,
  useNativeChatOffer,
  type NativeChatOffer
} from './NativeChatOfferActions'
import { googleOfferFace, type GoogleOfferFace } from './google-offer-face'
import { signInForGoogleOffer } from './google-offer-sign-in'
import { NativeChatBotKickoffContext } from './native-chat-bot-kickoff-view'

export function NativeChatGoogleOfferCard({
  bot,
  messageId
}: {
  bot: Bot
  messageId: string
}): React.JSX.Element {
  const t = useTranslate()
  const answering = useNativeChatOffer(bot.id, messageId, 'google')
  const chat = useContext(NativeChatBotKickoffContext)
  const setup = useConnectorSetup(bot)
  const turnOnGoogle = useTurnOnBotGoogle()
  const signIn = useGoogleSignIn(botTarget(bot), `offer:${messageId}`)
  const view = useGoogleHost(botTarget(bot))
  const google = view.status === 'ready' ? view.google : null
  const face = google ? googleOfferFace(google, bot.google === true) : { kind: 'connect' as const }
  const defaultAccount = face.kind === 'connect' ? null : face.defaultAccount
  const fallback = google?.accounts.find((account) => account.email === defaultAccount)
  const choices = googleSignInChoices(fallback)
  // The account this card connected, when it isn't the default; the bot is told to name it.
  const added = answering.sent?.[0] ?? null
  const shown = added ?? defaultAccount

  const signInThenTurnOn = (account?: string): Promise<void> =>
    signInForGoogleOffer({ bot, chat, signIn, choices, added, turnOnGoogle, answering, t }, account)

  const { newApp, updateNotice } = useGoogleNewApp(botTarget(bot), signIn, () => {
    void startGoogleSetupInChat(bot, 'chat', { newApp: true }).catch((error: unknown) =>
      toast.error(errorMessage(error))
    )
  })

  const footer =
    signIn.state.kind === 'waiting' || (face.kind === 'connected' && !face.canAdd) ? undefined : (
      <GoogleOfferActions
        t={t}
        face={face}
        offer={answering}
        onSignIn={(account) => void signInThenTurnOn(account)}
        onUseHostAccount={() => setup.start('google')}
        onNewApp={newApp}
      />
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
        face.kind === 'connected' ? (
          <NativeChatCardStatus tone="success">
            {t('components.native-chat.connectorOffer.connected', 'Connected')}
          </NativeChatCardStatus>
        ) : null
      }
      title={
        face.kind === 'connected' && shown
          ? t('bots.google.account', 'Google · {{email}}', { email: shown })
          : label
      }
      footer={footer}
    >
      {face.kind === 'connected' ? (
        added && defaultAccount && added !== defaultAccount ? (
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

/** The card's buttons: another account once connected, else the host's account or a first one. */
function GoogleOfferActions({
  t,
  face,
  offer,
  onSignIn,
  onUseHostAccount,
  onNewApp
}: {
  t: Translate
  face: GoogleOfferFace
  offer: NativeChatOffer
  onSignIn: (account?: string) => void
  onUseHostAccount: () => void
  onNewApp: () => void
}): React.JSX.Element {
  return face.kind === 'connected' ? (
    <NativeChatCardActions>
      <GoogleUseAnotherAccountMenu onSignIn={() => onSignIn()} onNewApp={onNewApp} />
    </NativeChatCardActions>
  ) : face.kind === 'choose' ? (
    <NativeChatOfferActions
      offer={offer}
      start={
        <GoogleUseAnotherAccountMenu
          variant="ghost"
          onSignIn={() => onSignIn()}
          onNewApp={onNewApp}
        />
      }
    >
      {face.reconnect ? (
        <Button type="button" size="sm" onClick={() => onSignIn(face.defaultAccount)}>
          {t('components.native-chat.googleOffer.reconnect', 'Reconnect {{email}}', {
            email: face.defaultAccount
          })}
        </Button>
      ) : (
        <Button type="button" size="sm" onClick={onUseHostAccount}>
          {t('components.native-chat.googleOffer.use', 'Use {{email}}', {
            email: face.defaultAccount
          })}
        </Button>
      )}
    </NativeChatOfferActions>
  ) : (
    <NativeChatOfferActions offer={offer}>
      <Button type="button" size="sm" onClick={onUseHostAccount}>
        {t('components.native-chat.connectorOffer.connectService', 'Connect {{service}}', {
          service: 'Google'
        })}
      </Button>
    </NativeChatOfferActions>
  )
}
