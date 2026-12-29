// Waiting asks what it waits on; every other move, Cancel too, happens at once.
import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { createContext, useContext, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  BOT_ITEM_LIMITS,
  formatBotItemNumber,
  type BotItem,
  type BotItemStatus
} from '../../../../../../shared/bots/items/bot-items'
import { useBotItemOffline } from '../bot-item-offline-context'

/** A Waiting move asking what it waits on, the items it moves, and the line to start from (a wait being
 *  edited). */
type BotItemNoting = { items: readonly BotItem[]; text?: string; startText?: string }

type NoteDraftState = [BotItemNoting | null, (value: BotItemNoting | null) => void]
const NoteDraft = createContext<NoteDraftState | null>(null)

/** Reassignment replaces the owner-scoped read while the same item's draft stays open. */
export function BotItemStatusNoteScope({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const draft = useState<BotItemNoting | null>(null)
  return <NoteDraft value={draft}>{children}</NoteDraft>
}

/** A move to any status: Waiting asks what it waits on first, in the returned dialog. */
export function useBotItemStatusNotes(
  move: (items: readonly BotItem[], to: BotItemStatus, note?: string) => void
): { move: (items: readonly BotItem[], to: BotItemStatus) => void; dialog: React.JSX.Element } {
  const local = useState<BotItemNoting | null>(null)
  const [noting, setNoting] = useContext(NoteDraft) ?? local
  return {
    move: (items, to) => {
      if (to !== 'waiting') {
        move(items, to)
        return
      }
      // Waiting again on one Waiting item edits what it waits on.
      const [only] = items
      const text = items.length === 1 ? only?.wait?.text : undefined
      setNoting({ items, ...(text ? { text, startText: text } : {}) })
    },
    dialog: (
      <BotItemStatusNoteDialog
        noting={noting}
        onChange={(text) => noting && setNoting({ ...noting, text })}
        onDone={({ items }, note) => {
          setNoting(null)
          move(items, 'waiting', note)
        }}
        onClose={() => setNoting(null)}
      />
    )
  }
}

function BotItemStatusNoteDialog({
  noting,
  onChange,
  onDone,
  onClose
}: {
  /** Null while closed. */
  noting: BotItemNoting | null
  onChange: (text: string) => void
  onDone: (noting: BotItemNoting, note: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  // Keep the last note visible while the dialog closes.
  const [shown, setShown] = useState<BotItemNoting | null>(null)
  if (noting !== null && noting !== shown) {
    setShown(noting)
  }
  const note = shown?.text ?? ''
  const count = shown?.items.length ?? 0
  const [attempted, setAttempted] = useSubmitAttempt(noting !== null)
  const noteError = useFieldError(attempted && !note.trim())
  const item = count === 1 ? shown?.items[0] : undefined
  const prompt = t('bots.items.wait.placeholder', 'Waiting on')
  const submit = (): void => {
    if (offline) {
      return
    }
    setAttempted(true)
    if (noting && note.trim()) {
      onDone(noting, note.trim())
    }
  }
  return (
    <Dialog open={noting !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="confirm"
        scrollable
        className="max-w-[min(420px,calc(100%-2rem))] scroll-py-3"
        onInteractOutside={preventOutsideDismissWhenDirty(
          () => note.trim() !== (shown?.startText ?? '').trim()
        )}
        {...(item ? {} : { 'aria-describedby': undefined })}
      >
        <DialogHeader>
          <DialogTitle>
            {count === 1
              ? t('bots.items.wait.title', 'What is this item waiting on?')
              : t('bots.items.wait.titleMany', 'What are {{count}} items waiting on?', { count })}
          </DialogTitle>
          {item ? (
            <DialogDescription className="[overflow-wrap:anywhere]">
              {formatBotItemNumber(item.number)} {item.title}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <form
          className="space-y-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <Input
            autoFocus
            {...noteError.props}
            value={note}
            maxLength={BOT_ITEM_LIMITS.wait}
            aria-label={prompt}
            placeholder={prompt}
            onChange={(event) => onChange(event.target.value)}
          />
          {noteError.hint}
        </form>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('bots.items.wait.keep', 'Cancel')}
          </Button>
          <Button size="sm" disabled={offline} onClick={submit}>
            {t('bots.items.wait.confirm', 'Set Waiting')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
