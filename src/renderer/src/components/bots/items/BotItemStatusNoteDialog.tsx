// Waiting asks what it waits on; every other move, Cancel too, happens at once.
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { toast } from 'sonner'
import type { BotRef } from '@/lib/bot-hosts'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useDeferredPending } from '../../native-chat/mcp/use-deferred-pending'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_ITEM_LIMITS,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import {
  BotItemOwnerChanged,
  botItemOwnerKeys,
  botItemWriteError,
  botItemsByBot,
  setBotItemsStatus
} from './bot-item-bulk-writes'

type BotItemNoting = {
  items: readonly BotItem[]
  owners: ReadonlyMap<string, string>
  text?: string
}

type WaitDraft = Pick<BotItemNoting, 'owners'> & { text: string; submitting?: boolean }
type WaitDialog = { noting: BotItemNoting; submitting?: boolean; error?: string }

// Reassignment can close the group pane entirely. Only keep recent notes, keyed by host and item.
export const BotItemWaitDraftScope = createContext<string | null>(null)
const WAIT_DRAFT_LIMIT = 32
const waitDrafts = new Map<string, WaitDraft>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function updateWaitDraft(
  scope: string | null,
  update: (current: WaitDraft | undefined) => WaitDraft | undefined
): void {
  if (!scope) {
    return
  }
  const current = waitDrafts.get(scope)
  const next = update(current)
  if (current === next) {
    return
  }
  waitDrafts.delete(scope)
  if (next?.text.trim()) {
    waitDrafts.set(scope, next)
    const oldest = waitDrafts.keys().next().value
    if (waitDrafts.size > WAIT_DRAFT_LIMIT && oldest !== undefined) {
      waitDrafts.delete(oldest)
    }
  }
  listeners.forEach((listener) => listener())
}

export function useBotItemWaitDraft() {
  const scope = useContext(BotItemWaitDraftScope)
  const draft = useSyncExternalStore(subscribe, () => (scope ? waitDrafts.get(scope) : undefined))
  return {
    draft,
    discard: () => updateWaitDraft(scope, (current) => (current === draft ? undefined : current))
  }
}

/** Waiting asks for a note first. Check every item's opening owner before sending any notes. */
export function useBotItemStatusNotes(
  bot: BotRef | ((item: BotItem) => BotRef | null),
  clearSelection?: () => void
) {
  const t = useTranslate()
  const [dialog, setDialog] = useState<WaitDialog | null>(null)
  const noting = dialog?.noting ?? null
  const active = useRef<BotItemNoting | null>(null)
  useLayoutEffect(() => {
    active.current = noting
    return () => {
      active.current = null
    }
  }, [noting])
  const scope = useContext(BotItemWaitDraftScope)
  const edit = ({ owners }: BotItemNoting, text: string) =>
    updateWaitDraft(scope, () => ({ owners, text }))
  const discard = (opening: BotItemNoting | null) =>
    updateWaitDraft(scope, (draft) => (draft?.owners === opening?.owners ? undefined : draft))
  const move = useLatestHandler(
    async (
      items: readonly BotItem[],
      to: BotItemStatus,
      note?: string,
      opening?: BotItemNoting
    ) => {
      const fail = (error: unknown, retry = opening) => {
        if (error instanceof BotItemOwnerChanged) {
          clearSelection?.()
        }
        const message = botItemWriteError(error, t)
        if (opening && retry) {
          updateWaitDraft(scope, (draft) =>
            draft?.owners === opening.owners
              ? { ...draft, owners: retry.owners, submitting: false }
              : draft
          )
          if (active.current === opening) {
            setDialog((current) =>
              current?.noting === opening ? { noting: retry, error: message } : current
            )
            return
          }
        }
        toast.error(message)
      }
      try {
        const groups = botItemsByBot(items, bot, opening?.owners)
        if (to === 'waiting' && note === undefined) {
          const text = items.length === 1 ? items[0]?.wait?.text : undefined
          setDialog({ noting: { items, owners: botItemOwnerKeys(groups), text } })
          return
        }
        if (opening) {
          setDialog({ noting: opening, submitting: true })
          updateWaitDraft(scope, (draft) =>
            draft?.owners === opening.owners ? { ...draft, submitting: true } : draft
          )
        }
        const results = await Promise.allSettled(
          groups.map(async ([ref, mine]) =>
            setBotItemsStatus(
              ref,
              mine.map((item) => item.uid),
              to,
              note
            )
          )
        )
        const failure = results.find((result) => result.status === 'rejected')
        if (failure) {
          if (opening && results.some((result) => result.status === 'fulfilled')) {
            const failed = groups.filter((_, index) => results[index].status === 'rejected')
            fail(failure.reason, {
              items: failed.flatMap(([, mine]) => mine),
              owners: botItemOwnerKeys(failed),
              text: note
            })
          } else {
            fail(failure.reason)
          }
          return
        }
        clearSelection?.()
        if (opening) {
          discard(opening)
          setDialog((current) => (current?.noting === opening ? null : current))
        }
      } catch (error) {
        fail(error)
      }
    }
  )
  const recover = (item: BotItem, text: string) => {
    const items = [item]
    const opening = { items, owners: botItemOwnerKeys(botItemsByBot(items, bot)), text }
    setDialog({ noting: opening })
    edit(opening, text)
  }
  return {
    move,
    // A remount interrupts the dialog even if the item later returns to the same bot.
    recover: noting ? null : recover,
    dialog: (
      <BotItemStatusNoteDialog
        dialog={dialog}
        onEdit={edit}
        onDone={(opening, note) => void move(opening.items, 'waiting', note, opening)}
        onClose={() => {
          discard(noting)
          setDialog(null)
        }}
      />
    )
  }
}

function BotItemStatusNoteDialog({
  dialog,
  onEdit,
  onDone,
  onClose
}: {
  /** Null while closed. */
  dialog: WaitDialog | null
  onEdit: (noting: BotItemNoting, text: string) => void
  onDone: (noting: BotItemNoting, note: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const noting = dialog?.noting ?? null
  const submitting = Boolean(dialog?.submitting)
  const spinning = useDeferredPending(submitting)
  const [note, setNote] = useState('')
  // Each opening starts from its own line, never what an earlier one left; closing keeps its words.
  const [shown, setShown] = useState<BotItemNoting | null>(null)
  if (noting !== null && noting !== shown) {
    setShown(noting)
    setNote(noting.text ?? '')
  }
  const count = shown?.items.length ?? 0
  const title = shown?.items[0]?.title ?? ''
  const submit = (): void => {
    if (noting && !submitting && note.trim()) {
      onDone(noting, note.trim())
    }
  }
  return (
    <Dialog open={noting !== null} onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent className="sm:max-w-sm" busy={submitting} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {count === 1
              ? t('bots.items.wait.titleOne', 'What is {{title}} waiting on?', { title })
              : t('bots.items.wait.titleMany', 'What are {{count}} items waiting on?', { count })}
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <Input
            autoFocus
            value={note}
            readOnly={submitting}
            maxLength={BOT_ITEM_LIMITS.wait}
            placeholder={t('bots.items.wait.placeholder', 'Waiting on')}
            onChange={(event) => {
              setNote(event.target.value)
              if (noting) {
                onEdit(noting, event.target.value)
              }
            }}
          />
        </form>
        {dialog?.error ? (
          <p role="alert" className="text-sm text-destructive">
            {dialog.error}
          </p>
        ) : null}
        <DialogFooter>
          <DialogCancel variant="ghost">{t('bots.items.wait.keep', 'Cancel')}</DialogCancel>
          <Button
            size="sm"
            className="relative"
            aria-busy={submitting}
            disabled={submitting || !note.trim()}
            onClick={submit}
          >
            <span className={spinning ? 'opacity-0' : undefined}>
              {t('bots.items.wait.confirm', 'Set Waiting')}
            </span>
            {spinning ? (
              <span className="absolute flex">
                <LoadingSpinner className="size-4" />
              </span>
            ) : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
