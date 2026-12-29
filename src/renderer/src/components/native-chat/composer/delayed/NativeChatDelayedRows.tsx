import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { NativeChatTimerEditor } from './NativeChatTimerEditor'
import { ArrowUp, Clock3, TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { DelayedChatSend } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'

function remainingTime(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const head = hours ? `${hours}:${String(minutes).padStart(2, '0')}` : String(minutes)
  return `${head}:${String(total % 60).padStart(2, '0')}`
}

export function NativeChatDelayedRows({
  rows,
  focusComposer
}: {
  rows: readonly DelayedChatSend[]
  focusComposer: () => void
}) {
  const t = useTranslate()
  const now = useNow(
    1_000,
    rows.some((row) => row.state === 'armed')
  )
  const warning = rows.some((row) => row.unsaved)
  return (
    <div
      className={cn(
        'scrollbar-sleek mb-1 overflow-y-auto border-b pb-1',
        warning ? 'max-h-32' : 'max-h-24'
      )}
    >
      {rows.map((row) => {
        if (row.unsaved) {
          return (
            <UnsavedTimer
              key={row.id}
              text={row.text}
              recovery={row.unsaved}
              focusComposer={focusComposer}
            />
          )
        }
        const mode = row.steer ? t('chatTimer.steer', 'Steer') : t('chatTimer.queue', 'Queue')
        return (
          <div
            key={row.id}
            className="flex items-center gap-1 pl-1.5 text-xs text-muted-foreground"
          >
            <Clock3 className="size-3.5 shrink-0" />
            <span
              role="timer"
              className="max-w-24 shrink-0 truncate font-medium tabular-nums text-foreground"
            >
              {row.state === 'armed'
                ? remainingTime(row.dueAt - now)
                : row.state === 'sending'
                  ? t('chatTimer.sending', 'Sending…')
                  : row.state === 'held'
                    ? t('chatTimer.held', 'On hold')
                    : t('chatTimer.check', 'Check chat')}
            </span>
            <span className="max-w-20 shrink-0 truncate">{mode}</span>
            <span className="min-w-0 flex-1 truncate px-1 text-foreground">
              {row.text.trim() || t('chatTimer.attachment', 'Attachment')}
            </span>
            {row.state !== 'sending' && (
              <NativeChatTimerEditor row={row} focusComposer={focusComposer} />
            )}
            {row.state !== 'sending' &&
              [
                ...(row.state === 'unknown'
                  ? []
                  : [
                      { label: t('chatTimer.sendNow', 'Send now'), Icon: ArrowUp, run: row.sendNow }
                    ]),
                {
                  label:
                    row.state === 'unknown'
                      ? t('chatTimer.dismiss', 'Dismiss this copy')
                      : t('chatTimer.cancel', 'Cancel delayed send'),
                  Icon: X,
                  run: row.cancel
                }
              ].map(({ label, Icon, run }) => (
                <Tooltip key={label}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost-inset"
                      size="icon-xs"
                      aria-label={label}
                      className="pointer-coarse:size-8"
                      onClick={() => {
                        void run()
                        focusComposer()
                      }}
                    >
                      <Icon className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {label}
                  </TooltipContent>
                </Tooltip>
              ))}
          </div>
        )
      })}
    </div>
  )
}

function UnsavedTimer({
  text,
  recovery,
  focusComposer
}: {
  text: string
  recovery: NonNullable<DelayedChatSend['unsaved']>
  focusComposer: () => void
}) {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const pause = recovery.intent === 'hold'
  async function retry() {
    if (pending) {
      return
    }
    setPending(true)
    const saved = await recovery.retry()
    setPending(false)
    if (saved) {
      focusComposer()
    }
  }
  return (
    <div className="px-1.5 py-1 text-xs">
      <div className="flex items-center gap-1.5">
        <TriangleAlert className="size-3.5 shrink-0 text-chat-warning" aria-hidden />
        <div className="min-w-0 flex-1 truncate text-muted-foreground">
          {text.trim() || t('chatTimer.attachment', 'Attachment')}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => void retry()}
        >
          {t('chatTimer.retry', 'Retry')}
        </Button>
      </div>
      <p role="alert" className="text-foreground">
        {pause
          ? t('chatTimer.stopUnsaved', 'Pause not saved. Restarting Orca may send this message.')
          : t(
              'chatTimer.cancelUnsaved',
              'Cancellation not saved. Restarting Orca may send this message.'
            )}
      </p>
    </div>
  )
}
