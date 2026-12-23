import { AudioLines } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openVoiceSettings } from '../../dictation/dictation-toasts'
import type { BotVoiceCall } from './use-bot-voice-call'

/** Starts and ends a voice call with the bot: one toggle beside dictation, pressed while the call runs. */
export function NativeChatVoiceCallButton({
  call,
  disabled
}: {
  call: BotVoiceCall
  /** The chat can't take a dictated message now. */
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const voice = useAppStoreKey('settings', (settings) => settings?.voice)
  if (call.phase !== 'off') {
    const endLabel = t('components.native-chat.voiceCall.endCall', 'End voice call')
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            size="icon-sm"
            aria-label={endLabel}
            aria-pressed
            onClick={call.end}
            className="pointer-coarse:size-11"
          >
            <AudioLines className="size-4 text-primary" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {endLabel}
        </TooltipContent>
      </Tooltip>
    )
  }
  // A call listens through dictation, so it needs dictation on with a speech model chosen.
  const setupReason =
    voice?.enabled !== true
      ? t(
          'components.native-chat.voiceCall.dictationOff',
          'Voice calls need dictation. Turn it on in Settings > Voice.'
        )
      : !voice.sttModel
        ? t(
            'components.native-chat.voiceCall.noModel',
            'Voice calls need a speech model. Choose one in Settings > Voice.'
          )
        : null
  const blockedReason =
    setupReason ??
    (disabled
      ? t(
          'components.native-chat.voiceCall.chatNotReady',
          'A voice call can start once this chat can take messages.'
        )
      : null)
  const label = blockedReason ?? t('components.native-chat.voiceCall.start', 'Start voice call')
  const button = (
    <Button
      type="button"
      variant={setupReason ? 'ghost-muted' : 'ghost'}
      size="icon-sm"
      aria-label={label}
      // Missing setup stays clickable and opens the settings that fix it.
      disabled={!setupReason && disabled}
      onClick={setupReason ? openVoiceSettings : call.start}
      className="pointer-coarse:size-11"
    >
      <AudioLines className="size-4" />
    </Button>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events, so the wrapper carries the hover. */}
        {!setupReason && disabled ? <span className="inline-flex">{button}</span> : button}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
