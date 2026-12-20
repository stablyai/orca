// The Google Connect card: with an account already on the bot's host, use it (the host's default) or
// use another account, through Google's account chooser or a new Google app set up in this chat.
import { useContext, useEffect, useRef } from 'react'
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
  refreshGoogle,
  useGoogleHost,
  type GoogleHostView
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
import type { GoogleServiceChoice } from '../../../../shared/google/google-scopes'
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
import {
  googleOfferConnectAction,
  googleOfferFace,
  googleOfferSignedInAnswer
} from './google-offer-face'
import { NativeChatBotKickoffContext } from './native-chat-bot-kickoff-view'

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

  const mountedRef = useRef(true)
  const connectingRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const signInThenTurnOn = async (
    account?: string,
    signInChoices: readonly GoogleServiceChoice[] = choices,
    options?: { fromConnect?: boolean; preserveRevoked?: boolean }
  ): Promise<void> => {
    const connected = await signIn.connect(signInChoices, account)
    const turnOn = options?.preserveRevoked
      ? async () => {
          toast.info(
            t('bots.access.fixGoogleDone', 'Google is off for {{name}}.', { name: bot.name })
          )
          return false
        }
      : turnOnGoogle
    if (!connected || !(await giveBotGoogleAccount(bot, connected.email, turnOn, readFreshBot))) {
      return
    }
    // The sign-in can take minutes; compare with the default as it is now, not at the click.
    const latest = await refreshGoogle(botTarget(bot))
    const answer = googleOfferSignedInAnswer(connected.email, {
      added,
      defaultAccount: latest.status === 'ready' ? (latest.google.defaultAccount ?? null) : null,
      fromConnect: options?.fromConnect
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

  const { newApp, updateNotice } = useGoogleNewApp(botTarget(bot), signIn, () => {
    void startGoogleSetupInChat(bot, 'chat', { newApp: true }).catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error))
    )
  })

  const connectFromOffer = async (): Promise<void> => {
    if (connectingRef.current) {
      return
    }
    const startedAllowed = bot.google === true
    connectingRef.current = true
    let latestView: GoogleHostView
    try {
      latestView = await refreshGoogle(botTarget(bot))
    } finally {
      connectingRef.current = false
    }
    if (!mountedRef.current) {
      return
    }
    if (latestView.status === 'failed') {
      toast.error(latestView.error)
      return
    }
    if (latestView.status === 'ready') {
      const action = googleOfferConnectAction(latestView.google, bot.google === true)
      if (action.kind === 'sign-in') {
        await signInThenTurnOn(action.account?.email, googleSignInChoices(action.account), {
          fromConnect: true,
          preserveRevoked: startedAllowed
        })
        return
      }
    }
    setup.start('google')
  }

  const waiting = signIn.state.kind === 'waiting'
  const footer = waiting ? undefined : face.kind === 'connected' ? (
    face.canAdd ? (
      <NativeChatCardActions>
        <GoogleUseAnotherAccountMenu onSignIn={() => void signInThenTurnOn()} onNewApp={newApp} />
      </NativeChatCardActions>
    ) : undefined
  ) : face.kind === 'choose' ? (
    <NativeChatOfferActions
      offer={answering}
      start={
        <GoogleUseAnotherAccountMenu
          variant="ghost"
          onSignIn={() => void signInThenTurnOn()}
          onNewApp={newApp}
        />
      }
    >
      {face.reconnect ? (
        <Button type="button" size="sm" onClick={() => void signInThenTurnOn(face.defaultAccount)}>
          {t('components.native-chat.googleOffer.reconnect', 'Reconnect {{email}}', {
            email: face.defaultAccount
          })}
        </Button>
      ) : (
        <Button type="button" size="sm" onClick={() => setup.start('google')}>
          {t('components.native-chat.googleOffer.use', 'Use {{email}}', {
            email: face.defaultAccount
          })}
        </Button>
      )}
    </NativeChatOfferActions>
  ) : (
    <NativeChatOfferActions offer={answering}>
      <Button type="button" size="sm" onClick={() => void connectFromOffer()}>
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
