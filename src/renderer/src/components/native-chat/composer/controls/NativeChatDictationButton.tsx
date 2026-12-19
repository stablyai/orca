import { Mic, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'

export type NativeChatDictationDisabledReason =
  | 'no-model'
  | 'disabled'
  | 'host-no-model'
  | 'host-disabled'
  | 'browser-mic-unavailable'

function disabledReasonCopy(reason: NativeChatDictationDisabledReason, t: Translate): string {
  switch (reason) {
    case 'no-model':
      return t(
        'components.native-chat.composer.dictationNoModel',
        'No speech model downloaded. Download one in Settings → Voice → Speech model.'
      )
    case 'disabled':
      return t(
        'components.native-chat.composer.dictationDisabled',
        'Voice dictation is off. Turn it on in Settings → Voice.'
      )
    case 'host-no-model':
      return t(
        'components.native-chat.composer.dictationNoModelOnHost',
        'No speech model downloaded. Download one in Settings → Voice → Speech model on the host.'
      )
    case 'host-disabled':
      return t(
        'components.native-chat.composer.dictationDisabledOnHost',
        'Voice dictation is off. Turn it on in Settings → Voice on the host.'
      )
    case 'browser-mic-unavailable':
      return t(
        'components.native-chat.composer.dictationUnavailableInBrowser',
        "Microphone access isn't available in this browser."
      )
  }
}

/** The composer's mic: a tap toggles dictation, or in hold mode it records while pressed. */
export function NativeChatDictationButton({
  disabled,
  disabledReason = null,
  isDictating,
  isHoldMode,
  onToggle,
  onHoldStart,
  onHoldEnd,
  compact = false
}: {
  disabled: boolean
  disabledReason?: NativeChatDictationDisabledReason | null
  isDictating: boolean
  isHoldMode: boolean
  onToggle: () => void
  onHoldStart: () => void
  onHoldEnd: () => void
  /** Compact 24px button for inline fields such as Needs-you "Other…" rows. */
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = isDictating
    ? t('components.native-chat.composer.stopDictation', 'Stop dictation')
    : t('components.native-chat.composer.startDictation', 'Start dictation')
  const disabledTooltip =
    disabled && !isDictating && disabledReason ? disabledReasonCopy(disabledReason, t) : null
  const shortcut = useOptionalShortcutLabel('voice.dictation')
  const holds = isHoldMode && !disabled
  const button = (
    <Button
      type="button"
      variant={isDictating ? 'secondary' : compact ? 'ghost-muted' : 'ghost'}
      size={compact ? 'icon-xs' : 'icon-sm'}
      aria-label={disabledTooltip ?? label}
      disabled={disabled}
      onClick={isHoldMode ? undefined : onToggle}
      onPointerDown={(event) => {
        if (!holds) {
          return
        }
        event.preventDefault()
        onHoldStart()
      }}
      onPointerUp={() => {
        if (holds) {
          onHoldEnd()
        }
      }}
      onPointerCancel={() => {
        if (holds) {
          onHoldEnd()
        }
      }}
      onPointerLeave={(event) => {
        if (holds && event.buttons === 1) {
          onHoldEnd()
        }
      }}
      className={compact ? 'pointer-coarse:size-8' : 'pointer-coarse:size-11'}
    >
      {isDictating ? (
        <Square className={compact ? 'size-3 fill-current' : 'size-3.5 fill-current'} />
      ) : (
        <Mic className={compact ? 'size-3.5' : 'size-4'} />
      )}
    </Button>
  )
  if (disabled && !disabledTooltip) {
    return button
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabledTooltip ? (
          // A disabled button gets no pointer events, so the wrapper carries the hover.
          <span className="inline-flex">{button}</span>
        ) : (
          button
        )}
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={4}
        wrap={disabledTooltip ? 'normal' : undefined}
        className={disabledTooltip ? 'max-w-72' : undefined}
      >
        {disabledTooltip ?? (
          <>
            {label}
            {shortcut ? <span className="ml-2 opacity-60">{shortcut}</span> : null}
          </>
        )}
      </TooltipContent>
    </Tooltip>
  )
}
