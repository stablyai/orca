import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Minus, Pencil, Plus, RotateCcw, Sparkles, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { BotChangedLines } from '@/components/bots/wishes/BotChangedLines'
import { SettingsInsetGroup } from '@/components/bots/settings-view/BotSettingsRows'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import { cn } from '@/lib/class-names'
import type { BotMemoryHistoryView } from '#shared/bots/soul-memory/bot-memory-history'
import {
  botMemoryHistoryAuthor,
  botMemoryHistoryKind,
  botMemoryHistoryRows,
  botMemoryHistorySummary,
  type BotMemoryHistoryKind
} from '#shared/bots/soul-memory/bot-memory-history-copy'

function dayLabel(at: number, now: Date, dayFormat: Intl.DateTimeFormat): string {
  const year = now.getFullYear()
  const month = now.getMonth()
  const day = now.getDate()
  if (at >= new Date(year, month, day).getTime()) {
    return translate('settings.bots.memoryHistory.today', 'Today')
  }
  // Yesterday can span 23 or 25 hours when the clocks change.
  if (at >= new Date(year, month, day - 1).getTime()) {
    return translate('settings.bots.memoryHistory.yesterday', 'Yesterday')
  }
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? date.toString() : dayFormat.format(date)
}

const ROW_ICONS: Record<BotMemoryHistoryKind, React.JSX.Element> = {
  'tidy-up': <Sparkles className="size-2.5" />,
  undo: <RotateCcw className="size-2.5" />,
  edit: <Pencil className="size-2.5" />,
  forget: <Minus className="size-2.5" />,
  add: <Plus className="size-2.5" />
}

function Row({
  row,
  soul,
  open,
  onToggle,
  onUndo
}: {
  row: BotMemoryHistoryView
  soul: boolean
  open: boolean
  onToggle: () => void
  onUndo: () => void
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const time = new Date(row.at).toLocaleTimeString(intlLocale, {
    hour: 'numeric',
    minute: '2-digit'
  })
  const subtitle = botMemoryHistoryAuthor(translate, row)
  return (
    <div
      data-inset-row=""
      data-row-icon=""
      className="px-3 py-2.5 transition-colors hover:bg-accent/40"
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-start gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onToggle}
      >
        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded bg-foreground/[0.07] text-muted-foreground">
          {ROW_ICONS[botMemoryHistoryKind(row)]}
        </span>
        <span className="min-w-0 flex-1 wrap-anywhere">
          <span className="block text-[13px] leading-[18px] text-foreground">
            {botMemoryHistorySummary(translate, row)}
          </span>
          <span className="mt-0.5 flex items-start gap-1.5 text-2xs text-muted-foreground">
            <span className="min-w-0 flex-1">{subtitle}</span>
            <span className="shrink-0 tabular-nums">{time}</span>
          </span>
        </span>
        <ChevronRight
          className={cn(
            'mt-1 size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150',
            open ? 'rotate-90' : null
          )}
        />
      </button>
      {open ? (
        <div className="mt-2.5 ml-6.5 space-y-2">
          <BotChangedLines rows={botMemoryHistoryRows(row.change, soul)} />
          {row.undoable ? (
            <div className="flex justify-end">
              <Button type="button" size="xs" variant="ghost" onClick={onUndo}>
                <Undo2 />
                {t('settings.bots.memoryHistory.undoAction', 'Undo')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** Every change to MEMORY.md, or each approved one to SOUL.md, newest first by day. */
export function BotMemoryHistory({
  load,
  undo,
  version,
  onChanged,
  soul = false
}: {
  load: () => Promise<BotMemoryHistoryView[]>
  undo: (id: string) => Promise<boolean>
  /** Reloads when it changes: the file as last read. */
  version: string
  onChanged: () => Promise<void>
  /** Under the soul, which shows none until there is one. */
  soul?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  // Days are named as of the load.
  const [loaded, setLoaded] = useState<{ rows: BotMemoryHistoryView[]; now: Date } | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  /** Why the soul's first read failed; any other failure is a passing message. */
  const [failed, setFailed] = useState<string | null>(null)
  const wasRead = useRef(false)
  // An Undo writes a row even when the file it reads back is byte for byte the same.
  const [again, setAgain] = useState(0)

  useEffect(() => {
    let current = true
    load().then(
      (rows) => {
        if (current) {
          wasRead.current = true
          setLoaded({ rows, now: new Date() })
          setFailed(null)
        }
      },
      (error: unknown) => {
        if (current && soul && !wasRead.current) {
          setFailed(botErrorMessage(error))
        } else if (current) {
          toast.error(botErrorMessage(error))
        }
      }
    )
    return () => {
      current = false
    }
  }, [load, soul, version, again])

  const undoRow = async (id: string): Promise<void> => {
    try {
      if (!(await undo(id))) {
        toast(
          t(
            'settings.bots.memoryHistory.nothingToUndo',
            'Nothing left to undo: those lines changed since.'
          )
        )
      }
    } catch (error) {
      toast.error(botErrorMessage(error))
    }
    setAgain((count) => count + 1)
    await onChanged()
  }

  if (loaded === null && failed !== null) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
        {failed}
        <Button variant="ghost" size="xs" onClick={() => setAgain((count) => count + 1)}>
          {t('settings.bots.retry', 'Retry')}
        </Button>
      </div>
    )
  }
  if (loaded === null) {
    return null
  }
  const { rows, now } = loaded
  if (rows.length === 0) {
    return soul ? null : (
      <p className="px-1 text-xs text-muted-foreground">
        {t('settings.bots.memoryHistory.empty', 'No changes yet.')}
      </p>
    )
  }

  const dayFormat = new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' })
  const groups: { day: string; rows: BotMemoryHistoryView[] }[] = []
  for (const row of rows) {
    const day = dayLabel(row.at, now, dayFormat)
    const last = groups.at(-1)
    if (last && last.day === day) {
      last.rows.push(row)
    } else {
      groups.push({ day, rows: [row] })
    }
  }

  return (
    <div className={cn('flex flex-col gap-3.5', soul && 'pb-6')}>
      {soul ? (
        <h2 className="px-1 text-sm font-medium">
          {t('settings.bots.memoryTabs.history', 'History')}
        </h2>
      ) : null}
      {groups.map((group) => (
        <SettingsInsetGroup key={group.day} title={group.day}>
          {group.rows.map((row) => (
            <Row
              key={row.id}
              row={row}
              soul={soul}
              open={open === row.id}
              onToggle={() => setOpen(open === row.id ? null : row.id)}
              onUndo={() => void undoRow(row.id)}
            />
          ))}
        </SettingsInsetGroup>
      ))}
    </div>
  )
}
