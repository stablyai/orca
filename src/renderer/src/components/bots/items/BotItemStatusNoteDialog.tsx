// Waiting asks what it waits on; every other move, Cancel too, happens at once.
import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { createContext, useContext, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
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
import { useAppStore } from '@/store'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  BOT_ITEM_LIMITS,
  formatBotItemNumber,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import type { DictationState } from '../../../../../shared/speech/speech-types'
import { useSendAfterDictation } from '../../dictation/use-dictation-queued-send'

/** A Waiting move asking what it waits on, the items it moves, and the line to start from (a wait being
 *  edited). `opening`: this showing of the dialog, so a press that waited can't save a later one. */
type BotItemNoting = { items: readonly BotItem[]; opening: symbol; text?: string }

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
      setNoting({ items, opening: Symbol(), ...(text ? { text } : {}) })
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

const isStopping = (state: DictationState): boolean => state === 'stopping'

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
  // Keep the last note visible while the dialog closes.
  const [shown, setShown] = useState<BotItemNoting | null>(null)
  if (noting !== null && noting !== shown) {
    setShown(noting)
  }
  const note = shown?.text ?? ''
  const text = note.trim()
  // Dictation can pass the field's maxLength; the host refuses a longer wait.
  const tooLong = text.length > BOT_ITEM_LIMITS.wait
  const count = shown?.items.length ?? 0
  const [attempted, setAttempted] = useSubmitAttempt(noting !== null)
  const noteError = useFieldError(
    attempted &&
      (tooLong
        ? `${t('bots.new.validation.identityTooLong', 'Too long')} · ${text.length}/${BOT_ITEM_LIMITS.wait}`
        : !text)
  )
  const item = count === 1 ? shown?.items[0] : undefined
  const prompt = t('bots.items.wait.placeholder', 'Waiting on')
  // The dictation pill is behind this dialog, so the button shows the wait.
  const stopping = useAppStoreKeyWhen(noting !== null, 'dictationState', isStopping, false)
  const [pressed, setPressed] = useState(false)
  if (pressed && !stopping) {
    setPressed(false)
  }
  const finishing = pressed && stopping
  const field = useRef<HTMLInputElement | null>(null)
  const sendAfterWords = useSendAfterDictation<symbol>(field, (opening) => {
    if (!noting || noting.opening !== opening) {
      return
    }
    setAttempted(true)
    if (text && !tooLong) {
      onDone(noting, text)
    }
  })
  const submit = (): void => {
    // Words land only in a focused field, and Set Waiting takes focus when pressed.
    field.current?.focus()
    sendAfterWords(noting?.opening)
    setPressed(isStopping(useAppStore.getState().dictationState))
  }
  return (
    <Dialog open={noting !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="confirm"
        scrollable
        className="max-w-[min(420px,calc(100%-2rem))] scroll-py-3"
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
            ref={field}
            autoFocus
            {...noteError.props}
            value={note}
            maxLength={BOT_ITEM_LIMITS.wait}
            aria-label={prompt}
            placeholder={prompt}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              // Enter held through a wait that saved nothing must not save by itself.
              if (event.key === 'Enter' && event.repeat) {
                event.preventDefault()
              }
            }}
          />
          {noteError.hint}
        </form>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('bots.items.wait.keep', 'Cancel')}
          </Button>
          <Button size="sm" aria-busy={finishing || undefined} onClick={submit}>
            {finishing ? (
              <>
                <LoaderCircle aria-hidden className="size-3 animate-spin" />
                {t('auto.components.dictation.DictationIndicator.finishing', 'Finishing…')}
              </>
            ) : (
              t('bots.items.wait.confirm', 'Set Waiting')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
