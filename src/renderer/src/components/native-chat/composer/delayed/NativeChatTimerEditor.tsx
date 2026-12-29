import { useLayoutEffect, useRef, useState } from 'react'
import { Pencil, Eye } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useNow } from '@/lib/window-activity/use-now'
import type { DelayedChatSend } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { DelayFields, useChatDelay } from './NativeChatSendIn'

const TIME = { hour: 'numeric', minute: '2-digit', second: '2-digit' } as const

export function NativeChatTimerEditor({
  row,
  focusComposer
}: {
  row: DelayedChatSend
  focusComposer: () => void
}) {
  const t = useTranslate()
  const [original, setOriginal] = useState<DelayedChatSend | null>(null)
  const [saving, setSaving] = useState(false)
  const editor = useRef<AbortController | null>(null)
  function releaseEditor() {
    editor.current?.abort()
    editor.current = null
  }
  useLayoutEffect(() => releaseEditor, [])
  const review = row.state === 'unknown'
  const stale =
    original !== null &&
    original !== row &&
    row.revision !== original.revision + (original.state === 'armed' ? 1 : 0)
  const title = review
    ? t('chatTimer.review', 'Review message')
    : t('chatTimer.edit', 'Edit delayed message')
  async function toggle(open: boolean) {
    if (saving) {
      return
    }
    if (!open) {
      releaseEditor()
      setOriginal(null)
      return
    }
    if (editor.current) {
      return
    }
    const owner = new AbortController()
    editor.current = owner
    const ready = review || (await row.pause(owner.signal))
    if (owner.signal.aborted) {
      return
    }
    if (ready) {
      setOriginal(row)
    } else {
      releaseEditor()
    }
  }
  return (
    <Popover open={original !== null} onOpenChange={(open) => void toggle(open)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost-inset"
              size="icon-xs"
              data-chat-timer-edit=""
              aria-label={title}
              className="pointer-coarse:size-8"
            >
              {review ? <Eye className="size-3.5" /> : <Pencil className="size-3.5" />}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {title}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        alignOffset={-64}
        collisionPadding={10}
        wheelScroll
        aria-label={title}
        className="w-80 max-w-[calc(100vw-1.5rem)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          focusComposer()
        }}
      >
        {stale && (
          <p role="alert" className="p-3 text-sm">
            {t(
              'chatTimer.conflict',
              'This timer changed in another window. Reopen it to see the latest message.'
            )}
          </p>
        )}
        {original && !stale && (
          <EditTimer
            row={row}
            original={original}
            title={title}
            saving={saving}
            setSaving={setSaving}
            cancel={() => void toggle(false)}
            close={() => {
              editor.current = null
              setOriginal(null)
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

function EditTimer({
  row,
  original,
  title,
  saving,
  setSaving,
  cancel,
  close
}: {
  row: DelayedChatSend
  original: DelayedChatSend
  title: string
  saving: boolean
  setSaving: (saving: boolean) => void
  cancel: () => void
  close: () => void
}) {
  const t = useTranslate()
  const now = useNow(1000)
  const delay = useChatDelay()
  const [text, setText] = useState(original.text)
  const [error, setError] = useState(false)
  const review = original.state === 'unknown'
  const keep = delay.amount === '' && original.dueAt > now
  const canSave = (keep || delay.valid) && (text.trim() !== '' || row.attachmentCount > 0)
  async function apply() {
    if (!canSave || saving) {
      return
    }
    setSaving(true)
    const saved = await row.save(text, keep ? undefined : delay.seconds * 1000).catch(() => false)
    setSaving(false)
    if (saved) {
      close()
    } else {
      setError(true)
    }
  }
  return (
    <div className="scrollbar-sleek flex max-h-(--radix-popover-content-available-height) flex-col gap-2.5 overflow-y-auto overscroll-contain p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          {row.steer ? t('chatTimer.steer', 'Steer') : t('chatTimer.queue', 'Queue')}
        </span>
      </div>
      <Textarea
        aria-label={title}
        rows={3}
        value={text}
        readOnly={review || saving}
        onChange={(event) => {
          setText(event.target.value)
          setError(false)
        }}
      />
      {row.attachmentCount > 0 && (
        <span className="text-xs text-muted-foreground">
          {t('chatTimer.files', 'Attachments stay with this message.')}
        </span>
      )}
      {review ? (
        <p className="text-xs text-muted-foreground">
          {t('chatTimer.uncertain', 'Check the chat for delivery before sending another copy.')}
        </p>
      ) : (
        <>
          <div className="text-xs text-muted-foreground">
            {keep
              ? t('chatTimer.keep', 'Keep {{time}} or choose a new delay.', {
                  time: uiDateTimeFormat(TIME).format(original.dueAt)
                })
              : t('chatTimer.newDelay', 'Set a new delay from the moment you save.')}
          </div>
          <DelayFields delay={delay} disabled={saving} />
          {error && (
            <span role="alert" className="text-xs text-destructive">
              {t('chatTimer.saveFailed', 'Check the text and delay. Your changes weren’t saved.')}
            </span>
          )}
          <div className="flex items-center justify-end gap-1">
            <Button type="button" size="sm" variant="ghost" onClick={cancel} disabled={saving}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || !canSave}
              onClick={() => void apply()}
            >
              {t('chatTimer.save', 'Save timer')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
