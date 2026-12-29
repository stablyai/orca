import { useContext, useState } from 'react'
import type { AutomationRunMessage } from '../../../../../src/shared/automations/automation-run-message'
import type { AutomationRunResend } from '../../../../../src/shared/automations/automation-run-row-words'
import { botRunSendAgain } from '../../../bots/core/bot-sheet-operations'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { triggerError } from '../../../platform/haptics/haptics'
import { MobileNativeChatBotIdentityContext } from '../mobile-native-chat-bot-identity'
import { useMobileBotCardHost } from './bot-cards/mobile-bot-card-host'

/** Sends a wait's run that couldn't start once more, as the desktop's row does; null when it can't. */
export function useMobileAutomationSendAgain(
  run: AutomationRunMessage,
  resend: AutomationRunResend
): { send: () => void; busy: boolean; sent: boolean; error: string | null } | null {
  const t = useMobileTranslation()
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const client = useMobileBotCardHost()?.client ?? null
  const [sending, setSending] = useState<'idle' | 'busy' | 'sent'>('idle')
  const [error, setError] = useState<string | null>(null)
  if (resend === 'none' || run.wait === undefined || !bot?.botId || !bot.sessionId || !client) {
    return null
  }
  const { botId, sessionId } = bot
  return {
    busy: sending === 'busy',
    sent: sending === 'sent' || resend === 'sent',
    error,
    send: () => {
      setSending('busy')
      setError(null)
      void botRunSendAgain
        .request(client, { botId, sessionId, runId: run.runId })
        .then((reply) => {
          botRunSendAgain.interpret(reply)
          setSending('sent')
        })
        .catch(() => {
          triggerError()
          setSending('idle')
          // As the desktop: the host's refusals are codes, not sentences for the owner.
          setError(t('bots.errors.generic', 'Something went wrong. Try again.'))
        })
    }
  }
}
