import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import { botErrorMessage } from '../bots/core/bot-presentation'
import { giveBotGoogleAccount, readFreshBot } from '../bots/google/give-bot-google-account'
import type { googleSignInChoices } from '../bots/google/google-account-readiness'
import { refreshGoogle } from '../bots/google/google-connect-client'
import { tellGoogleConnected } from '../bots/google/google-connected-answer'
import type { useGoogleSignIn } from '../bots/google/use-google-sign-in'
import type { useTurnOnBotGoogle } from '../bots/google/use-turn-on-bot-google'
import { googleOfferSignedInAnswer } from './google-offer-face'
import type { NativeChatBotKickoffView } from './native-chat-bot-kickoff-view'
import { callOfferAnswer, type NativeChatOffer } from './NativeChatOfferActions'

type GoogleOfferSignIn = {
  bot: Bot
  chat: NativeChatBotKickoffView | null
  signIn: Pick<ReturnType<typeof useGoogleSignIn>, 'connect'>
  choices: ReturnType<typeof googleSignInChoices>
  /** The account the card connected before, if any. */
  added: string | null
  turnOnGoogle: ReturnType<typeof useTurnOnBotGoogle>
  answering: NativeChatOffer
  t: Translate
}

/** Signs in to a Google account, turns Google on for the bot, and tells its chat which account it got. */
export async function signInForGoogleOffer(
  { bot, chat, signIn, choices, added, turnOnGoogle, answering, t }: GoogleOfferSignIn,
  account?: string
): Promise<void> {
  const connected = await signIn.connect(choices, account)
  if (
    !connected ||
    !(await giveBotGoogleAccount(bot, connected.email, turnOnGoogle, readFreshBot))
  ) {
    return
  }
  // The sign-in can take minutes; compare with the default as it is now, not at the click.
  const latest = await refreshGoogle(botTarget(bot))
  const answer = googleOfferSignedInAnswer(connected.email, {
    added,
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
      const text = t('components.native-chat.googleOffer.useAccount', 'Use {{email}} for Google.', {
        email: connected.email
      })
      if (again) {
        answering.sendAgain(text, chosen)
      } else {
        answering.send(text, chosen)
      }
    },
    failed: (error) => toast.error(botErrorMessage(error))
  })
}
