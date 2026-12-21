// Continue on an error row whose turn ended because the agent could not reach its API.
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatInterruptedContinueButton } from '../../usage/NativeChatInterruptedContinue'
import type { NativeChatOrcaStopView } from './native-chat-orca-stop-context'

/** The Continue for this row, when it is the latest turn's lost-connection error. */
export function nativeChatNetworkContinueOf(
  view: NativeChatOrcaStopView,
  messageId: string | undefined
): ((hadFocus?: boolean) => void) | null {
  return messageId !== undefined && messageId === view.networkFailureRowId
    ? (view.continueNetworkFailure ?? null)
    : null
}

export function NativeChatNetworkContinueButton({
  onContinue
}: {
  onContinue: (hadFocus?: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <NativeChatInterruptedContinueButton
      onContinue={onContinue}
      explanation={t(
        'components.native-chat.interruptedContinue.networkExplanation',
        'Asks the agent to continue where it left off.'
      )}
    />
  )
}

/** Says the chat continues by itself once the API answers, with a way to stop that. */
export function NativeChatNetworkAutoNote({
  view
}: {
  view: NativeChatOrcaStopView
}): React.JSX.Element | null {
  const t = useTranslate()
  const onCancel = view.cancelNetworkAutoContinue
  if (!view.networkAutoWaiting) {
    return null
  }
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <p>
        {t(
          'components.native-chat.interruptedContinue.networkAutoWaiting',
          'This chat continues by itself when the internet is back.'
        )}
      </p>
      {onCancel ? (
        <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={onCancel}>
          {t('components.native-chat.interruptedContinue.networkAutoCancel', "Don't continue")}
        </Button>
      ) : null}
    </div>
  )
}
