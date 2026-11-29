// A new bot's failed setup step and how to fix it: the chat row's setup button (Use default command,
// Sign in, Install), then, once a Command reset for that failure is acknowledged, Try again. The reset
// never retries by itself, so the user always takes the second step.
import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../shared/bot-types'
import type { BotSetupStep } from '../../../../shared/bots/bot-setup-steps'
import { NativeChatSetupButton } from '../native-chat/host-access/NativeChatSetupButton'
import { useNativeChatHostSetupView } from '../native-chat/host-access/native-chat-host-setup'
import { isCommandResetFor } from '../native-chat/host-access/native-chat-command-reset'

async function tryAgain(bot: Bot): Promise<void> {
  try {
    await callRuntimeRpc(botTarget(bot), 'bots.kickoff.retry', { botId: bot.id })
  } catch (error) {
    console.error('Failed to retry a bot kickoff:', error)
    toast.error(translate('bots.firstScreen.retryFailed', 'Could not try again. Try in a moment.'))
  }
}

export function BotTryAgainButton({
  bot,
  variant
}: {
  bot: Bot
  variant: 'outline' | 'default'
}): React.JSX.Element {
  const t = useTranslate()
  const [asked, setAsked] = useState(false)
  return (
    <Button
      variant={variant}
      size="xs"
      disabled={asked}
      onClick={() => {
        setAsked(true)
        void tryAgain(bot).finally(() => setAsked(false))
      }}
    >
      <RotateCcw />
      {t('bots.firstScreen.tryAgain', 'Try again')}
    </Button>
  )
}

/** True when this failed step offers its own Try again, after its Command reset was acknowledged. */
export function botSetupStepTriesAgain(
  step: BotSetupStep,
  setup: ReturnType<typeof useNativeChatHostSetupView>
): boolean {
  return (
    step.state === 'failed' &&
    step.failureKind === 'agentCommandExited' &&
    isCommandResetFor(setup?.resetCommand, step.failureId)
  )
}

export function BotSetupStepFix({
  bot,
  step
}: {
  bot: Bot
  step: BotSetupStep
}): React.JSX.Element | null {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  if (step.state !== 'failed' || !step.failureKind) {
    return null
  }
  if (botSetupStepTriesAgain(step, setup)) {
    return (
      <div className="mt-1 ml-5.5">
        <BotTryAgainButton bot={bot} variant="default" />
      </div>
    )
  }
  return (
    <div className="mt-1 ml-5.5 empty:hidden">
      <NativeChatSetupButton
        failureKind={step.failureKind}
        rowId={undefined}
        failure={step.failureId}
        failedCommand={step.failure?.agentCommand}
      />
      {step.failureKind === 'agentCommandExited' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.firstScreen.retryAfterReset',
            'After resetting the command, choose Try again below.'
          )}
        </p>
      ) : null}
    </div>
  )
}
