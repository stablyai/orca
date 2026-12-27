// "Last tidy-up": summary title + expandable one-line rows, with quiet Undo confirmation and Done.
import { useId, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { formatAutomationDateTime } from '@/components/automations/automation-page-parts'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  tidyUpChangeCount,
  type BotTidyUpView
} from '../../../../../shared/bots/soul-memory/bot-tidy-up'

type TidyUpRun = NonNullable<BotTidyUpView['last']>

/** Rows shown before "Show all"; longer runs reveal the rest in a capped inner scroll. */
const ROW_LIMIT = 5

/** "Today, 3:12 AM · read 4 chats · took 2 min". */
export function tidyUpRunMeta(run: TidyUpRun, withChats = true): string {
  const minutes = Math.max(1, Math.round(run.tookMs / 60_000))
  return [
    formatAutomationDateTime(run.at),
    ...(withChats
      ? [
          translate('settings.bots.tidyUp.readChats', 'read {{count}} chats', {
            count: run.chats,
            defaultValue_one: 'read {{count}} chat'
          })
        ]
      : []),
    translate('settings.bots.tidyUp.took', 'took {{value}} min', { value: minutes })
  ].join(' · ')
}

/** Each tidying change, as one line. */
function tidiedLines(run: TidyUpRun, t: Translate): string[] {
  return [
    ...(run.merged > 0
      ? [
          t('settings.bots.tidyUp.merged', 'Merged {{count}} repeated lines', {
            count: run.merged,
            defaultValue_one: 'Merged {{count}} repeated line'
          })
        ]
      : []),
    ...run.replaced.map((fact) =>
      t('settings.bots.tidyUp.replaced', 'Marked replaced: {{fact}}', { fact })
    ),
    ...run.filed.map(({ topic, count }) =>
      t('settings.bots.tidyUp.filed', 'Filed {{count}} lines into memory/{{topic}}.md', {
        count,
        topic,
        defaultValue_one: 'Filed {{count}} line into memory/{{topic}}.md'
      })
    ),
    ...(run.moved > 0
      ? [
          t('settings.bots.tidyUp.moved', 'Moved {{count}} old lines to memory/archive.md', {
            count: run.moved,
            defaultValue_one: 'Moved {{count}} old line to memory/archive.md'
          })
        ]
      : [])
  ]
}

function keyedLines(lines: readonly string[]): { key: string; text: string }[] {
  const seen = new Map<string, number>()
  return lines.map((text) => {
    const count = (seen.get(text) ?? 0) + 1
    seen.set(text, count)
    return { key: count === 1 ? text : `${text}#${count}`, text }
  })
}

function ReviewRow({
  text,
  expanded,
  muted = false,
  controlsId,
  onToggle
}: {
  text: string
  expanded: boolean
  muted?: boolean
  controlsId?: string
  onToggle: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controlsId}
      title={expanded ? undefined : text}
      className={cn(
        'group flex w-full cursor-pointer items-baseline gap-2 rounded-md px-2 py-1 text-left text-[13px] leading-normal outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
        muted ? 'text-muted-foreground' : 'text-foreground'
      )}
      onClick={onToggle}
    >
      <span
        className={cn(
          'min-w-0 flex-1',
          expanded ? 'break-words [overflow-wrap:anywhere]' : 'truncate'
        )}
      >
        {text}
      </span>
      <ChevronRight
        aria-hidden="true"
        className={cn(
          'size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
          expanded
            ? 'mt-1 self-start rotate-90 opacity-100'
            : 'self-center opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
        )}
      />
    </button>
  )
}

function BotTidyUpReviewBody({
  run,
  doneRef,
  onClose,
  onUndo
}: {
  run: TidyUpRun
  doneRef: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
  onUndo: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const tidiedListId = useId()
  const [expandedLearned, setExpandedLearned] = useState<ReadonlySet<string>>(() => new Set())
  const [tidiedExpanded, setTidiedExpanded] = useState(false)
  const [confirmingUndo, setConfirmingUndo] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const pendingFocusRef = useRef<'cancel' | 'undo' | 'done' | 'revealed' | null>(null)

  const learned = keyedLines(run.learned)
  const learnedCount = learned.length
  const tidiedCount = tidyUpChangeCount(run) - learnedCount
  const tidied = tidiedCount > 0 ? keyedLines(tidiedLines(run, t)) : []
  const canUndo = !run.undone && run.rowId !== null
  const showConfirm = confirmingUndo && canUndo
  const rowCount = learnedCount + (tidied.length > 0 ? 1 : 0)
  const collapsed = !showAll && rowCount > ROW_LIMIT
  // Why: after Show all, keyboard users land on the first row it revealed, not back at the top.
  const focusRevealed = (index: number) =>
    index === ROW_LIMIT
      ? (node: HTMLLIElement | null): void => {
          if (node && pendingFocusRef.current === 'revealed') {
            pendingFocusRef.current = null
            node.querySelector('button')?.focus()
          }
        }
      : undefined

  const title =
    learnedCount > 0
      ? t('settings.bots.tidyUp.learnedCount', 'Learned {{count}} things', {
          count: learnedCount,
          defaultValue_one: 'Learned {{count}} thing'
        })
      : t('settings.bots.tidyUp.nothingLearned', 'Nothing new learned')

  const meta = run.undone
    ? t('settings.bots.tidyUp.undoneMeta', 'Undone · MEMORY.md is back as it was')
    : run.chats > 0
      ? t('settings.bots.tidyUp.fromChatsAt', 'From {{count}} chats · {{at}}', {
          count: run.chats,
          at: formatAutomationDateTime(run.at, t),
          defaultValue_one: 'From {{count}} chat · {{at}}'
        })
      : formatAutomationDateTime(run.at, t)

  const tidiedRowLabel =
    learnedCount > 0
      ? t('settings.bots.tidyUp.alsoTidied', 'Also tidied {{count}} lines', {
          count: tidiedCount,
          defaultValue_one: 'Also tidied {{count}} line'
        })
      : t('settings.bots.memoryHistory.tidied', 'Tidied {{count}} lines', {
          count: tidiedCount,
          defaultValue_one: 'Tidied {{count}} line'
        })

  const toggleLearned = (key: string): void => {
    setExpandedLearned((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{meta}</DialogDescription>
      </DialogHeader>
      {rowCount > 0 ? (
        <ul
          className={cn(
            'grid grid-cols-[minmax(0,1fr)] gap-0.5',
            // Why: the revealed list scrolls inside a fixed cap; the padding keeps focus rings unclipped.
            rowCount > ROW_LIMIT
              ? '-mx-[11px] -my-[3px] max-h-[188px] overflow-y-auto px-[3px] py-[3px] scrollbar-sleek'
              : '-mx-2'
          )}
        >
          {(collapsed ? learned.slice(0, ROW_LIMIT) : learned).map(({ key, text }, index) => (
            <li key={key} ref={focusRevealed(index)} className="min-w-0">
              <ReviewRow
                text={text}
                expanded={expandedLearned.has(key)}
                onToggle={() => toggleLearned(key)}
              />
            </li>
          ))}
          {tidied.length > 0 && !collapsed ? (
            <li ref={focusRevealed(learnedCount)} className="min-w-0">
              <ReviewRow
                text={tidiedRowLabel}
                expanded={tidiedExpanded}
                muted
                controlsId={tidiedExpanded ? tidiedListId : undefined}
                onToggle={() => setTidiedExpanded((prev) => !prev)}
              />
              {tidiedExpanded ? (
                <ul
                  id={tidiedListId}
                  className="mb-1 grid gap-1 pe-2 ps-7 text-[13px] leading-normal text-foreground"
                >
                  {tidied.map(({ key, text }) => (
                    <li key={key} className="min-w-0 break-words [overflow-wrap:anywhere]">
                      {text}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ) : null}
        </ul>
      ) : null}
      {collapsed ? (
        <button
          type="button"
          className="-mx-2 -my-1 w-fit cursor-pointer rounded-md px-2 py-1 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={() => {
            pendingFocusRef.current = 'revealed'
            setShowAll(true)
          }}
        >
          {t('settings.bots.tidyUp.showAll', 'Show all ({{count}})', { count: rowCount })}
        </button>
      ) : null}
      {showConfirm ? (
        <DialogFooter
          start={
            <span className="text-[13px] text-muted-foreground">
              {t('settings.bots.tidyUp.undoConfirmLead', 'MEMORY.md goes back as it was.')}
            </span>
          }
        >
          <Button
            ref={(node) => {
              if (node && pendingFocusRef.current === 'cancel') {
                pendingFocusRef.current = null
                node.focus()
              }
            }}
            type="button"
            variant="ghost-muted"
            size="sm"
            onClick={() => {
              pendingFocusRef.current = 'undo'
              setConfirmingUndo(false)
            }}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              pendingFocusRef.current = 'done'
              setConfirmingUndo(false)
              onUndo()
            }}
          >
            {t('settings.bots.tidyUp.undoAction', 'Undo')}
          </Button>
        </DialogFooter>
      ) : (
        <DialogFooter>
          {canUndo ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  data-slot="button"
                  ref={(node) => {
                    if (node && pendingFocusRef.current === 'undo') {
                      pendingFocusRef.current = null
                      node.focus()
                    }
                  }}
                  type="button"
                  variant="ghost-muted"
                  size="sm"
                  onClick={() => {
                    pendingFocusRef.current = 'cancel'
                    setConfirmingUndo(true)
                  }}
                >
                  {t('settings.bots.tidyUp.undoAction', 'Undo')}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4} wrap="normal" className="max-w-56">
                {t(
                  'settings.bots.tidyUp.undoTip',
                  'Puts MEMORY.md back as it was before this tidy-up. Copies in topic files and the archive stay.'
                )}
              </TooltipContent>
            </Tooltip>
          ) : null}
          <Button
            ref={(node) => {
              doneRef.current = node
              if (node && pendingFocusRef.current === 'done') {
                pendingFocusRef.current = null
                node.focus()
              }
            }}
            type="button"
            size="sm"
            onClick={onClose}
          >
            {t('settings.bots.tidyUp.done', 'Done')}
          </Button>
        </DialogFooter>
      )}
    </>
  )
}

export function BotTidyUpReview({
  run,
  open,
  onOpenChange,
  onUndo
}: {
  run: TidyUpRun
  open: boolean
  onOpenChange: (open: boolean) => void
  onUndo: () => void
}): React.JSX.Element {
  const doneRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="confirm"
        className="max-w-[min(400px,calc(100%-2rem))] sm:max-w-[400px]"
        scrollable
        // Done, not Undo: opening the summary should never leave a whole-run Undo one key away.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          doneRef.current?.focus({ preventScroll: true })
        }}
      >
        <BotTidyUpReviewBody
          key={run.at}
          run={run}
          doneRef={doneRef}
          onClose={() => onOpenChange(false)}
          onUndo={onUndo}
        />
      </DialogContent>
    </Dialog>
  )
}
