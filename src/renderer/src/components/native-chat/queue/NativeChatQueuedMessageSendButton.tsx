import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { NativeChatPendingIcon } from '@/components/native-chat/queue/NativeChatPendingIcon'
import {
  QueuedMessageSendNowIcon,
  type queuedMessageCardSendNow
} from '@/components/native-chat/queue/NativeChatQueuedMessageSendNow'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

// Steer's glyphs start with their own blank edge: pulled in to the icon buttons' inset (from the
// button's 6px), the gap before them matches the row's other gaps.
const STEER_GLYPH = 'size-3 ml-[calc(var(--queued-row-inset)-var(--spacing)*1.5)]'

/** A queued row's Steer, Interrupt or Send; after a failed send it reads Retry and its tooltip says why. */
export function QueuedMessageSendButton({
  sendNow,
  failure,
  showsFailureGlyph,
  showsShortcut,
  sending,
  busy,
  held,
  onSend,
  manual = false
}: {
  sendNow: ReturnType<typeof queuedMessageCardSendNow>
  /** Why the last send failed; null unless this button retries it. */
  failure: string | null
  /** The row's own failure glyph gave way to a drag grip, so this button carries it. */
  showsFailureGlyph: boolean
  /** The chord sends this card, so it shows as the queue's head. */
  showsShortcut: boolean
  sending: boolean
  busy: boolean
  /** The chat is stopping. */
  held: boolean
  manual?: boolean
  onSend: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const retries = failure !== null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={showsShortcut && !busy ? 'queued-head-steer' : 'ghost'}
          size="xs"
          className="min-h-[24px] min-w-[24px]"
          data-queued-message-send={manual ? undefined : true}
          data-manual-send={manual ? '' : undefined}
          onMouseDown={manual ? (event) => event.preventDefault() : undefined}
          onClick={(event) => {
            if (!manual || event.detail <= 1) {
              onSend()
            }
          }}
          disabled={held || busy}
        >
          <NativeChatPendingIcon pending={sending} className={STEER_GLYPH}>
            {retries && showsFailureGlyph ? (
              <AlertCircle className={cn(STEER_GLYPH, 'text-destructive')} />
            ) : (
              <QueuedMessageSendNowIcon action={sendNow.action} className={STEER_GLYPH} />
            )}
          </NativeChatPendingIcon>
          {retries ? t('components.native-chat.queuedMessages.retry', 'Retry') : sendNow.label}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <span className="flex items-center gap-2">
          <span>{retries ? failure : sendNow.hint}</span>
          {showsShortcut ? (
            <ShortcutKeyCombo
              keys={isMacPlatform() ? ['⌘', '⇧', '⏎'] : ['Ctrl', 'Shift', 'Enter']}
            />
          ) : null}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
