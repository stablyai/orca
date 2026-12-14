// Turning Google on for the bot with a setup's account, shared by its Connect and Connected cards.
import React, { useContext, useRef } from 'react'
import { toast } from 'sonner'
import { useNativeChatViewGuard } from '../../../native-chat/pane/ownership/native-chat-view-memory'
import { NativeChatBotKickoffContext } from '../../../native-chat/native-chat-bot-kickoff-view'
import { botErrorMessage } from '../../bot-presentation'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import type { GoogleSetupRun } from '../../../../../../shared/google/google-setup-run'
import { googleSetupConnectOpen } from '../../../../../../shared/google/google-setup-card-view'
import type { GoogleAccountChoiceBot } from '../GoogleAccountsChoice'
import { refreshGoogle } from '../google-connect-client'
import { tellGoogleConnected } from '../google-connected-answer'
import { giveBotGoogleAccount, readFreshBot } from '../give-bot-google-account'
import { useTurnOnBotGoogle } from '../use-turn-on-bot-google'
import { answerGoogleSetup, readGoogleSetupRun } from './google-setup-run-store'

const failed = (error: unknown): void => void toast.error(botErrorMessage(error))

/** Gives the bot a setup's account, then ends the run's connect step while it still waits on it
 *  (answers carry no run id), else tells the bot. Kept per run, so its two cards share one grant. */
export function useGoogleSetupGrant(
  bot: GoogleAccountChoiceBot,
  run: GoogleSetupRun
): { granting: boolean; grant: (email: string) => Promise<void> } {
  const turnOn = useTurnOnBotGoogle()
  const chat = useContext(NativeChatBotKickoffContext)
  const [granting, setGranting] = useNativeChatViewGuard(`google-setup-grant:${run.id}`, false)
  const tell = (email: string): Promise<void> =>
    tellGoogleConnected(botTarget(bot), {
      hidden: () =>
        callBotRpc(bot, 'google.bot.connected', {
          botId: bot.id,
          account: email,
          ...(chat?.sessionId ? { sessionId: chat.sessionId } : {})
        }).then(() => undefined, failed),
      typed: () =>
        void chat?.send(
          translate('components.native-chat.googleOffer.useAccount', 'Use {{email}} for Google.', {
            email
          })
        ),
      failed
    })
  const grant = async (email: string): Promise<void> => {
    setGranting(true)
    try {
      const host = await refreshGoogle(botTarget(bot))
      const shown = host.status === 'ready' ? host.google.accounts.map((entry) => entry.email) : []
      const given = await giveBotGoogleAccount(bot, email, turnOn, readFreshBot, shown)
      const live = given && (await readGoogleSetupRun(bot).catch(() => null))
      const answered =
        live &&
        live.id === run.id &&
        googleSetupConnectOpen(live) &&
        (await answerGoogleSetup(bot, 'step', ['done', 'connect']).then(
          () => true,
          () => false
        ))
      if (given === 'widened' && !answered) {
        await tell(email)
      }
    } finally {
      setGranting(false)
    }
  }
  return { granting, grant }
}

/** Whether the bot can use the account, as a live line, and the one button that fixes it. Focus moves
 *  to the line once a press of that button has taken it away. */
export function GoogleTurnOnLine({
  botName,
  canUse,
  signedOut = false,
  text,
  granting,
  waiting = false,
  onPress
}: {
  botName: string
  canUse: boolean
  signedOut?: boolean
  text: string
  granting: boolean
  waiting?: boolean
  onPress: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const pressed = useRef(false)
  return (
    <>
      <span
        ref={(node) => {
          if (node && canUse && pressed.current && document.activeElement === document.body) {
            pressed.current = false
            node.focus()
          }
        }}
        role="status"
        tabIndex={-1}
        aria-busy={granting}
        className="outline-none [overflow-wrap:anywhere]"
      >
        {granting
          ? t('bots.google.turningOn', 'Turning on…')
          : canUse
            ? text
            : signedOut
              ? t('bots.google.row.signedOut', 'Signed out by Google')
              : t('bots.google.notOnYet', 'Not on for {{bot}} yet.', { bot: botName })}
      </span>
      {canUse ? null : (
        <Button
          size="xs"
          variant={signedOut ? 'outline' : undefined}
          disabled={granting || waiting}
          aria-label={
            signedOut
              ? undefined
              : t('bots.google.turnOnFor', 'Turn on Google for {{bot}}', { bot: botName })
          }
          onClick={() => {
            pressed.current = true
            onPress()
          }}
        >
          {signedOut
            ? t('bots.google.reconnect', 'Reconnect')
            : t('bots.google.turnOn.confirm', 'Turn on')}
        </Button>
      )}
    </>
  )
}
