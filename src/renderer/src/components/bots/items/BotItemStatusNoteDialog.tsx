// Waiting asks what it waits on; every other move, Cancel too, happens at once.
import { createContext, useContext, useState } from 'react'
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
import { Input } from '@/components/ui/input'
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

type WaitDraft = { noting: BotItemNoting; text: string }
const WaitDraftContext = createContext<WaitDraft | null>(null)
const SetWaitDraftContext = createContext<React.Dispatch<
  React.SetStateAction<WaitDraft | null>
> | null>(null)

/** Scoped to one host and item, so a change of bot can close the dialog without losing its text. */
export function BotItemWaitDraftScope({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const [draft, setDraft] = useState<WaitDraft | null>(null)
  return (
    <SetWaitDraftContext value={setDraft}>
      <WaitDraftContext value={draft}>{children}</WaitDraftContext>
    </SetWaitDraftContext>
  )
}

export function useBotItemWaitDraft(): WaitDraft | null {
  return useContext(WaitDraftContext)
}

/** Waiting asks for a note first. Check every item's opening owner before sending any notes. */
export function useBotItemStatusNotes(
  bot: BotRef | ((item: BotItem) => BotRef | null),
  clearSelection?: () => void
) {
  const t = useTranslate()
  const [noting, setNoting] = useState<BotItemNoting | null>(null)
  const setDraft = useContext(SetWaitDraftContext)
  const discard = (opening: BotItemNoting | null) =>
    setDraft?.((draft) => (draft?.noting === opening ? null : draft))
  const move = useLatestHandler(
    async (
      items: readonly BotItem[],
      to: BotItemStatus,
      note?: string,
      expected?: ReadonlyMap<string, string>
    ) => {
      try {
        const groups = botItemsByBot(items, bot, expected)
        if (to === 'waiting' && note === undefined) {
          const text = items.length === 1 ? items[0]?.wait?.text : undefined
          setNoting({ items, owners: botItemOwnerKeys(groups), text })
          return
        }
        await Promise.all(
          groups.map(([ref, mine]) =>
            setBotItemsStatus(
              ref,
              mine.map((item) => item.uid),
              to,
              note
            )
          )
        )
        clearSelection?.()
        if (to === 'waiting') {
          discard(noting)
        }
      } catch (error) {
        if (error instanceof BotItemOwnerChanged) {
          clearSelection?.()
        }
        toast.error(botItemWriteError(error, t))
      }
    }
  )
  return {
    move,
    recover: (item: BotItem, text: string) => {
      const items = [item]
      const opening = { items, owners: botItemOwnerKeys(botItemsByBot(items, bot)), text }
      setNoting(opening)
      setDraft?.({ noting: opening, text })
    },
    dialog: (
      <BotItemStatusNoteDialog
        noting={noting}
        onEdit={(opening, text) => setDraft?.({ noting: opening, text })}
        onDone={({ items, owners }, note) => {
          setNoting(null)
          void move(items, 'waiting', note, owners)
        }}
        onClose={() => {
          discard(noting)
          setNoting(null)
        }}
      />
    )
  }
}

function BotItemStatusNoteDialog({
  noting,
  onEdit,
  onDone,
  onClose
}: {
  /** Null while closed. */
  noting: BotItemNoting | null
  onEdit: (noting: BotItemNoting, text: string) => void
  onDone: (noting: BotItemNoting, note: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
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
    if (noting && note.trim()) {
      onDone(noting, note.trim())
      setNote('')
    }
  }
  return (
    <Dialog open={noting !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm" aria-describedby={undefined}>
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
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('bots.items.wait.keep', 'Cancel')}
          </Button>
          <Button size="sm" disabled={!note.trim()} onClick={submit}>
            {t('bots.items.wait.confirm', 'Set Waiting')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
