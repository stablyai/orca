import type { RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WORKER_DOCK_SURFACE_CLASS } from './WorkerDockPill'
import { WorkerDockPanelHeader } from './WorkerDockHeadActions'
import { workerDockEmptyCopy } from './worker-dock-labels'
import { workerDockListKeyTarget } from './worker-dock-scroll-anchor'
import {
  BotChatOpenQuestionCard,
  type BotChatOpenQuestionsProp
} from '../../../bot-items/BotChatOpenQuestionCard'

/** Floating popover panel above the worker dock pill, holding open questions above the Running list. */
export function WorkerDockPanel({
  cardRef,
  viewportRef,
  listId,
  regionLabel,
  budget,
  fade,
  expanded,
  hasWorkers,
  unlisted,
  unread,
  bulk,
  headActions,
  botQuestions,
  activeQuestionIndex,
  onActiveQuestionIndexChange,
  onClose,
  onScroll,
  navIds,
  onFocusChip,
  onFocusRow,
  children
}: {
  cardRef: RefObject<HTMLDivElement | null>
  viewportRef: RefObject<HTMLDivElement | null>
  listId: string
  regionLabel: string
  budget: number
  fade: string | undefined
  expanded: boolean
  hasWorkers: boolean
  unlisted: boolean
  unread: boolean
  bulk: boolean
  headActions: Parameters<typeof WorkerDockPanelHeader>[0]['actions']
  botQuestions?: BotChatOpenQuestionsProp
  activeQuestionIndex: number
  onActiveQuestionIndexChange: (index: number) => void
  onClose: () => void
  onScroll: React.UIEventHandler<HTMLDivElement>
  navIds: readonly string[]
  onFocusChip: () => void
  onFocusRow: (index: number) => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const hasQuestions = Boolean(botQuestions && botQuestions.items.length > 0)
  return (
    <div
      ref={cardRef}
      data-worker-dock-panel=""
      data-worker-dock-card={expanded ? '' : undefined}
      data-state={expanded ? 'open' : 'closed'}
      // Leaving, the rows still draw but take no focus or presses.
      inert={!expanded}
      className={cn(
        hasQuestions
          ? 'pointer-events-auto border border-border bg-sidebar text-foreground dark:border-white/10'
          : WORKER_DOCK_SURFACE_CLASS,
        'relative z-20 flex w-full max-w-[36.25rem] origin-bottom flex-col rounded-xl shadow-floating',
        // The popover recipe, compositor-only: fade with a small rise and scale.
        'duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.985] data-[state=open]:slide-in-from-bottom-1 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.985] data-[state=closed]:slide-out-to-bottom-1 data-[state=closed]:fill-mode-forwards motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none',
        // Bridges the gap to the chip, so crossing it never leaves the hover zone.
        'after:absolute after:inset-x-0 after:top-full after:h-2.5',
        !expanded && 'pointer-events-none'
      )}
    >
      {hasQuestions && botQuestions ? (
        <BotChatOpenQuestionCard
          bot={botQuestions.bot}
          items={botQuestions.items}
          activeIndex={activeQuestionIndex}
          onActiveIndexChange={onActiveQuestionIndexChange}
          onAnswered={(item, eventId) => {
            botQuestions.onAnswered(item.uid, eventId)
            if (botQuestions.items.length <= 1) {
              onClose()
            }
          }}
          onAnswerFailed={(item, eventId) => botQuestions.onAnswerFailed?.(item.uid, eventId)}
        />
      ) : null}
      {hasWorkers ? (
        <>
          <WorkerDockPanelHeader hasQuestions={hasQuestions} bulk={bulk} actions={headActions} />
          <div className={cn('flex flex-col', hasQuestions ? 'px-2 pt-0 pb-2' : 'p-1.5')}>
            {/* Above the scrolling list, so row positions there are the list's own. */}
            {unlisted || unread ? (
              <p className="flex h-[30px] shrink-0 items-center px-2 text-xs text-muted-foreground">
                {workerDockEmptyCopy(t, unlisted).note}
              </p>
            ) : null}
            <div
              ref={viewportRef}
              id={listId}
              role="region"
              aria-label={regionLabel}
              className="scrollbar-sleek min-h-0 overflow-y-auto overscroll-contain"
              style={{ maxHeight: budget, maskImage: fade }}
              onScroll={onScroll}
              onKeyDown={(event) => {
                const next = workerDockListKeyTarget(event, navIds)
                if (next !== null) {
                  event.preventDefault()
                  if (next === 'chip') {
                    onFocusChip()
                  } else {
                    onFocusRow(next)
                  }
                }
              }}
            >
              {children}
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
