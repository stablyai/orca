import { Mic, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'

/** The composer's mic: a tap toggles dictation, or in hold mode it records while pressed. */
export function NativeChatDictationButton({
  disabled,
  isDictating,
  isHoldMode,
  onToggle,
  onHoldStart,
  onHoldEnd,
  compact = false
}: {
  disabled: boolean
  isDictating: boolean
  isHoldMode: boolean
  onToggle: () => void
  onHoldStart: (pointerId?: number) => void
  onHoldEnd: (pointerId?: number) => void
  /** Compact 24px button for inline fields such as Needs-you "Other…" rows. */
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = isDictating
    ? t('components.native-chat.composer.stopDictation', 'Stop dictation')
    : t('components.native-chat.composer.startDictation', 'Start dictation')
  const shortcut = useOptionalShortcutLabel('voice.dictation')
  const holds = isHoldMode && !disabled
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={isDictating ? 'secondary' : compact ? 'ghost-muted' : 'chat-ghost'}
          size={compact ? 'icon-xs' : 'icon-sm'}
          aria-label={label}
          disabled={disabled}
          onClick={isHoldMode ? undefined : onToggle}
          onPointerDown={(event) => {
            if (!holds) {
              return
            }
            event.preventDefault()
            onHoldStart(event.pointerId)
          }}
          onPointerUp={(event) => {
            if (holds) {
              onHoldEnd(event.pointerId)
            }
          }}
          onPointerCancel={(event) => {
            if (holds) {
              onHoldEnd(event.pointerId)
            }
          }}
          onPointerLeave={(event) => {
            if (holds && event.buttons === 1) {
              onHoldEnd(event.pointerId)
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
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
        {shortcut ? <span className="ml-2 opacity-60">{shortcut}</span> : null}
      </TooltipContent>
    </Tooltip>
  )
}
