import { useTranslate } from '@/i18n/use-translate'
import { useEffect, useLayoutEffect, type KeyboardEvent, type RefObject } from 'react'
import { ChevronUp } from 'lucide-react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { cn } from '@/lib/class-names'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import { workerChipAnchor } from './worker-chip-slot'
import type { WorkerDockGlyph as Glyph } from './worker-dock-card-order'
import { botChatOpenQuestionCountLabel } from '../../../bot-items/bot-chat-open-questions'

// Where Jump to latest rests: above the chip, or 8px above the open panel.
const JUMP_LIFT = '--native-chat-worker-jump-lift'

// A zero-height row at the transcript's end: the chip sits on it, over the transcript (which keeps
// room for it at its end), and the open panel floats above the chip.
export const WORKER_DOCK_FLOAT_CLASS = 'pointer-events-none relative h-0 shrink-0'
// The chip's footprint over the transcript's end: the transcript pads its end by this, so its last
// line still clears the chip.
const CHIP_ROOM = '--native-chat-worker-chip-room'
// The transcript's least height while the chip shows, kept even when the dock takes its floor.
const CHIP_FLOOR = '--native-chat-worker-chip-floor'
// Raised over the transcript, opaque even when the chat's message-box surface is translucent.
export const WORKER_DOCK_SURFACE_CLASS =
  'pointer-events-auto border border-border bg-chat-canvas bg-[linear-gradient(var(--color-chat-composer-surface),var(--color-chat-composer-surface))] text-foreground'

/** The chip's one dot: the worst state among the workers. Red needs you, the dot grid while
 *  work runs, yellow waiting, green done; false (nothing could be read) is a grey ring. */
function WorkerDockChipDot({ glyph, terminal }: { glyph: Glyph | false; terminal: boolean }) {
  if (glyph === 'running') {
    return <WorkerDockGlyph glyph="running" chip terminal={terminal} />
  }
  return (
    <span aria-hidden="true" className="inline-flex size-3 shrink-0 items-center justify-center">
      <span
        className={cn(
          'block size-2 rounded-full',
          (glyph === 'ask' || glyph === 'failed') && 'bg-destructive',
          glyph === 'queued' && 'bg-status-warning',
          glyph === 'done' && 'bg-status-success',
          glyph === false && 'border-[1.5px] border-muted-foreground'
        )}
      />
    </span>
  )
}

/** The chip's text. Short of room, what needs you or runs ("2 needs you") stays whole and the
 *  worker count after it ("· 5 workers") drops out whole, onto a hidden second line, rather than
 *  being cut to a dangling "·…". */
function WorkerDockChipLabel({ label }: { label: string }) {
  const [lead, ...rest] = label.split(' · ')
  return (
    <span data-worker-dock-pill-title="" className="flex h-[1lh] min-w-0 flex-wrap overflow-hidden">
      <span className={rest.length ? 'shrink-0' : 'min-w-0 truncate'}>{lead}</span>
      {/* Each trailing segment wraps on its own, so a narrow pane drops the rightmost count first. */}
      {rest.map((part, index) => (
        <span key={index} className="shrink-0">{`\u00a0· ${part}`}</span>
      ))}
    </span>
  )
}

export type WorkerDockPillQuestions = {
  count: number
  text: string
  hasWorkers: boolean
}

/** The worker chip ("3 running"), or integrated with open questions when present. It stays put while the panel opens above it. */
export function WorkerDockPill({
  pill,
  glyph,
  label,
  spokenLabel = label,
  ariaLabel,
  commandsOnly = false,
  latest,
  total,
  expanded,
  listId,
  onToggle,
  onEnterList,
  questions
}: {
  pill: RefObject<HTMLButtonElement | null>
  glyph: Glyph | false
  /** The chip's text: how many run or need you, or what is known. */
  label: string
  /** The chip's count for assistive technology, both groups in full. */
  spokenLabel?: string
  /** The chip's whole accessible name, when it lists no worker of this chat (Other chats only). */
  ariaLabel?: string
  /** Only background commands are listed: the running chip draws a terminal, not the worker grid. */
  commandsOnly?: boolean
  /** The most relevant worker's title, for assistive technology. */
  latest: string
  total: number
  expanded: boolean
  listId: string
  /** A pointer's press, or a key's (Enter or Space: a click with no detail). */
  onToggle: (by: 'pointer' | 'key') => void
  /** Moves focus into the open panel's first row. */
  onEnterList: () => void
  /** Present only while live items have open, unanswered questions. */
  questions?: WorkerDockPillQuestions
}) {
  const t = useTranslate()
  const questionAriaLabel = questions
    ? questions.hasWorkers
      ? t(
          'components.native-chat.workerDock.questionsAndWorkersLabel',
          '{{count}} open questions: {{question}}, {{workers}}',
          {
            count: questions.count,
            question: questions.text,
            workers: spokenLabel
          }
        )
      : t(
          'components.native-chat.workerDock.questionsLabel',
          '{{count}} open questions: {{question}}',
          {
            count: questions.count,
            question: questions.text
          }
        )
    : undefined
  return (
    <button
      ref={pill}
      type="button"
      data-worker-dock-pill=""
      aria-expanded={expanded}
      aria-controls={expanded ? listId : undefined}
      // The visible text leads the name; the latest worker's title follows it.
      aria-label={
        questionAriaLabel ??
        ariaLabel ??
        (total === 0 || label === latest
          ? undefined
          : t('components.native-chat.workerDock.chipLabel', '{{label}}, latest: {{title}}', {
              label: spokenLabel,
              title: latest
            }))
      }
      className={cn(
        questions
          ? 'flex h-7 w-full min-w-0 items-center justify-start gap-[7px] rounded-[inherit] pr-2.5 pl-2 text-xs whitespace-nowrap hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
          : 'flex h-6 w-full min-w-0 items-center justify-start gap-2 rounded-[inherit] pr-2.5 pl-3 text-xs whitespace-nowrap hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        expanded && 'bg-accent'
      )}
      onClick={(event) => onToggle(event.detail === 0 ? 'key' : 'pointer')}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        // The panel sits above the chip, so up (or down, as before) moves into its first row.
        if (expanded && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault()
          onEnterList()
        }
      }}
    >
      {questions ? (
        <>
          <span
            data-bot-question-pill-count=""
            className={cn(
              'inline-flex h-[17px] min-w-[17px] shrink-0 items-center justify-center rounded-full bg-agent-question text-2xs leading-none font-semibold tabular-nums text-primary-foreground',
              questions.count >= 10 ? 'px-1.5' : 'px-1'
            )}
          >
            {botChatOpenQuestionCountLabel(questions.count)}
          </span>
          <span
            data-bot-question-pill-text=""
            className="min-w-0 max-w-[340px] truncate font-medium text-foreground"
          >
            {questions.text}
          </span>
          {questions.hasWorkers ? (
            <>
              <span aria-hidden="true" className="shrink-0 text-muted-foreground/65">
                ·
              </span>
              <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
                <WorkerDockChipDot glyph={glyph} terminal={commandsOnly} />
                <WorkerDockChipLabel label={label} />
              </span>
            </>
          ) : null}
        </>
      ) : (
        <>
          <WorkerDockChipDot glyph={glyph} terminal={commandsOnly} />
          <WorkerDockChipLabel label={label} />
        </>
      )}
      <ChevronUp
        aria-hidden="true"
        className={cn(
          'size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
          expanded && 'rotate-180'
        )}
      />
    </button>
  )
}

// A dialog, menu or toast a row opened is portalled out of the card but still belongs to it.
const KEEPS_CARD_OPEN =
  '[role="dialog"],[role="alertdialog"],[data-radix-popper-content-wrapper],[data-sonner-toaster]'

/** While the card is open, a press anywhere outside the pill and the card folds it, as Escape does. */
export function useWorkerDockOutsidePress(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  onOutside: () => void
): void {
  const fold = useLatestHandler(onOutside)
  useEffect(() => {
    if (!open) {
      return
    }
    const press = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element) || root.current?.contains(target)) {
        return
      }
      // Folding under a row's dialog would unmount the row it returns focus to. This pane's Jump to
      // latest shares the card's slot: folding on its press would move it before the click lands.
      // Another pane's Jump is just outside.
      const pane = root.current?.closest('[data-native-chat-root]')
      const ownJump = Boolean(
        pane?.contains(target) && target.closest('[data-native-chat-jump-latest]')
      )
      // A dialog in another pane's chat (its subagent sheet) is outside too.
      const keeper = target.closest(KEEPS_CARD_OPEN)
      const keeperPane = keeper?.closest('[data-native-chat-root]')
      if (!ownJump && !(keeper && (!keeperPane || keeperPane === pane))) {
        fold()
      }
    }
    document.addEventListener('pointerdown', press, true)
    return () => document.removeEventListener('pointerdown', press, true)
  }, [root, open, fold])
}

/** Where the chip's settings live: the main transcript's own column (the message list holding the
 *  transcript, the chip's row and the task list), so a subagent sheet in the same pane gets none. */
export function workerDockScope(row: Element | null | undefined): HTMLElement | null {
  return workerChipAnchor(row)?.parentElement ?? null
}

/** While the chip shows, the transcript keeps room for it at its end and Jump to latest rests 12px
 *  above it; while the panel is drawn, 8px above the panel rather than hiding behind it. The pane
 *  keeps the transcript at least the chip's height when the dock takes its floor. Read from the
 *  chip's row, the chip and the stack of panel and chip, again only when the stack changes height. */
export function useWorkerDockJumpLift({
  root,
  chip,
  stack,
  shown,
  open,
  placement
}: {
  root: RefObject<HTMLElement | null>
  /** The chip's box. */
  chip: RefObject<HTMLElement | null>
  /** The chip with the panel above it, when drawn. */
  stack: RefObject<HTMLElement | null>
  shown: boolean
  /** The panel is drawn. */
  open: boolean
  /** The slot the chip draws in: moved to another, it measures again there. */
  placement: HTMLElement | null
}): void {
  // The transcript's end room and the pane's floor are the chip's and outlive the panel's opening
  // and closing: dropped and set again around a toggle, the transcript lost its end padding for the
  // layout read in between, which moved a transcript pinned to its end.
  useLayoutEffect(() => {
    const scope = workerDockScope(root.current)
    const pane = root.current?.closest<HTMLElement>('[data-native-chat-root]')
    if (!shown || !scope || !pane) {
      return
    }
    return () => {
      scope.style.removeProperty(CHIP_ROOM)
      scope.style.removeProperty(JUMP_LIFT)
      pane.style.removeProperty(CHIP_FLOOR)
    }
  }, [root, shown, placement])
  useLayoutEffect(() => {
    const row = root.current
    const box = chip.current
    const whole = stack.current
    const scope = workerDockScope(row)
    const pane = row?.closest<HTMLElement>('[data-native-chat-root]')
    if (
      !shown ||
      !row ||
      !box ||
      !whole ||
      !scope ||
      !pane ||
      typeof ResizeObserver === 'undefined'
    ) {
      return
    }
    const place = () => {
      const folded = box.offsetHeight
      const above = Math.max(
        0,
        row.getBoundingClientRect().top - box.getBoundingClientRect().bottom
      )
      writeWorkerDockVar(scope, CHIP_ROOM, `${above + folded}px`)
      writeWorkerDockVar(pane, CHIP_FLOOR, `${above + folded}px`)
      // Jump keeps its 12px rest above the chip, and 8px above the open panel.
      writeWorkerDockVar(
        scope,
        JUMP_LIFT,
        `${above + (open ? whole.offsetHeight + 8 : folded + 12)}px`
      )
    }
    const observer = workerDockHeightObserver(place)
    observer.observe(whole)
    place()
    return () => observer.disconnect()
  }, [root, chip, stack, shown, open, placement])
}

/** Writes only a changed value, so an unchanged one restyles nothing. */
function writeWorkerDockVar(element: HTMLElement, name: string, value: string): void {
  if (element.style.getPropertyValue(name) !== value) {
    element.style.setProperty(name, value)
  }
}

/** A ResizeObserver that calls `onHeight` only when an observed element's height changes. */
export function workerDockHeightObserver(onHeight: () => void): ResizeObserver {
  const heights = new Map<Element, number>()
  return new ResizeObserver((entries) => {
    let changed = false
    for (const entry of entries) {
      const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height
      changed = changed || heights.get(entry.target) !== height
      heights.set(entry.target, height)
    }
    if (changed) {
      onHeight()
    }
  })
}
