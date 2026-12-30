import type { MouseEventHandler } from 'react'
import { ArrowUp, Loader2, Square } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatComposerPrimaryButton } from './NativeChatComposerPrimaryButton'

/** One button for Send and Stop, so a double-click on Send still reads as one when it becomes Stop. */
export function NativeChatComposerSendStopButton({
  stops,
  isStopping,
  escapeStopArmed,
  sendPending,
  sendDisabled,
  sendReason,
  focusComposer,
  onClick
}: {
  stops: boolean
  isStopping: boolean
  escapeStopArmed: boolean
  sendPending: boolean
  sendDisabled: boolean
  sendReason: string | null
  focusComposer?: () => void
  onClick: MouseEventHandler<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const escapeAgain = t(
    'components.native-chat.composer.escapeAgainToStop',
    'Press Esc again to stop'
  )
  const stopLabel = isStopping
    ? t('components.native-chat.status.stopping', 'Stopping…')
    : escapeStopArmed
      ? escapeAgain
      : t('components.native-chat.stop', 'Stop the agent')
  return (
    <>
      <span role="status" className="sr-only">
        {escapeStopArmed ? escapeAgain : null}
      </span>
      <NativeChatComposerPrimaryButton
        data-native-chat-critical-action={stops ? 'stop' : undefined}
        focusComposer={focusComposer}
        aria-label={
          stops ? stopLabel : (sendReason ?? t('components.native-chat.composer.send', 'Send'))
        }
        disabled={!escapeStopArmed && (sendDisabled || (stops && isStopping))}
        size={escapeStopArmed ? 'wide' : 'default'}
        onClick={onClick}
        variant={stops ? 'composer-secondary' : 'composer-primary'}
      >
        {stops ? (
          <>
            <Square className="size-3.5 fill-current" />
            {escapeStopArmed ? t('components.native-chat.approval.escKey', 'Esc') : null}
          </>
        ) : sendPending ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <ArrowUp className="size-4" />
        )}
      </NativeChatComposerPrimaryButton>
    </>
  )
}
