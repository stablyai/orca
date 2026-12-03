// Waiting asks what it waits on; closing an open item with open PRs, live workers, or active waits
// confirms first; every other move happens at once.
import { useState } from 'react'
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
import {
  BOT_ITEM_LIMITS,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import {
  hasBotItemOpenWork,
  openWorkForClosingItems,
  type BotItemOpenWork
} from '../../../../../shared/bots/bot-item-open-work'

/** A Waiting move asking what it waits on, the items it moves, and the line to start from (a wait being
 *  edited). */
type BotItemNoting = { items: readonly BotItem[]; text?: string }

type BotItemClosingConfirm = {
  items: readonly BotItem[]
  to: 'done' | 'canceled'
  openWork: BotItemOpenWork
}

const MAX_SHOWN_OPEN_WORK_ROWS = 6

/** A move to any status: Waiting asks what it waits on, closing with open work confirms first. */
export function useBotItemStatusNotes(
  move: (items: readonly BotItem[], to: BotItemStatus, note?: string) => void
): { move: (items: readonly BotItem[], to: BotItemStatus) => void; dialog: React.JSX.Element } {
  const [noting, setNoting] = useState<BotItemNoting | null>(null)
  const [closing, setClosing] = useState<BotItemClosingConfirm | null>(null)
  return {
    move: (items, to) => {
      if (to === 'waiting') {
        // Waiting again on one Waiting item edits what it waits on.
        const [only] = items
        const text = items.length === 1 ? only?.wait?.text : undefined
        setNoting({ items, ...(text ? { text } : {}) })
        return
      }
      if (to === 'done' || to === 'canceled') {
        const openWork = openWorkForClosingItems(items)
        if (hasBotItemOpenWork(openWork)) {
          setClosing({ items, to, openWork })
          return
        }
      }
      move(items, to)
    },
    dialog: (
      <>
        <BotItemStatusNoteDialog
          noting={noting}
          onDone={({ items }, note) => {
            setNoting(null)
            move(items, 'waiting', note)
          }}
          onClose={() => setNoting(null)}
        />
        <BotItemOpenWorkCloseDialog
          closing={closing}
          onConfirm={({ items, to }) => {
            setClosing(null)
            move(items, to)
          }}
          onClose={() => setClosing(null)}
        />
      </>
    )
  }
}

export function BotItemOpenWorkCloseDialog({
  closing,
  onConfirm,
  onClose
}: {
  /** Null while closed. */
  closing: BotItemClosingConfirm | null
  onConfirm: (closing: BotItemClosingConfirm) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [shown, setShown] = useState<BotItemClosingConfirm | null>(null)
  if (closing !== null && closing !== shown) {
    setShown(closing)
  }
  const count = shown?.items.length ?? 0
  const title = shown?.items[0]?.title ?? ''
  const to = shown?.to ?? 'done'
  const work = shown?.openWork ?? { pullRequests: [], workers: [], automations: [] }
  const lines = [
    ...work.pullRequests.map((pr) => ({
      key: `pr:${pr.ref}`,
      kind:
        pr.state === 'draft'
          ? t('bots.items.closeGuard.draftPr', 'Draft PR')
          : t('bots.items.closeGuard.openPr', 'Open PR'),
      label: `#${pr.number}${pr.title ? ` ${pr.title}` : ''}`
    })),
    ...work.workers.map((w) => ({
      key: `worker:${w.latest ?? w.ref}`,
      kind: t('bots.items.closeGuard.liveWorker', 'Live worker'),
      label: w.title ?? w.latest ?? w.ref
    })),
    ...work.automations.map((a) => ({
      key: `wait:${a.ref}`,
      kind: t('bots.items.closeGuard.activeWait', 'Active wait'),
      label: a.name ?? a.ref
    }))
  ]
  const visible = lines.slice(0, MAX_SHOWN_OPEN_WORK_ROWS)
  const hidden = lines.length - visible.length
  const heading =
    to === 'done'
      ? count === 1
        ? t('bots.items.closeGuard.doneOne', 'Mark “{{title}}” done?', { title })
        : t('bots.items.closeGuard.doneMany', 'Mark {{count}} items done?', { count })
      : count === 1
        ? t('bots.items.closeGuard.cancelOne', 'Cancel “{{title}}”?', { title })
        : t('bots.items.closeGuard.cancelMany', 'Cancel {{count}} items?', { count })
  return (
    <Dialog open={closing !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.items.closeGuard.description',
              'Open work is still attached. Closing won’t stop running workers or cancel active waits.'
            )}
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
          {visible.map((entry) => (
            <li key={entry.key} className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 font-medium text-foreground">{entry.kind}</span>
              <span className="min-w-0 truncate text-muted-foreground">{entry.label}</span>
            </li>
          ))}
          {hidden > 0 ? (
            <li className="text-muted-foreground">
              {t('bots.items.closeGuard.more', 'and {{count}} more', { count: hidden })}
            </li>
          ) : null}
        </ul>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('bots.items.closeGuard.keepOpen', 'Keep open')}
          </Button>
          <Button size="sm" onClick={() => closing && onConfirm(closing)}>
            {to === 'done'
              ? t('bots.items.closeGuard.confirmDone', 'Mark done anyway')
              : t('bots.items.closeGuard.confirmCancel', 'Cancel anyway')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function BotItemStatusNoteDialog({
  noting,
  onDone,
  onClose
}: {
  /** Null while closed. */
  noting: BotItemNoting | null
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
            onChange={(event) => setNote(event.target.value)}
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
