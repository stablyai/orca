import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref
} from 'react'
import { useShallow } from '@/store/shallow'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { QueuedMessageReorder } from './use-structured-agent-session-queued-reorder'

export type QueuedMessageDragPresentation = {
  rowRef: Ref<HTMLLIElement>
  rowStyle: CSSProperties
  grip: ReactNode
  insertion: 'before' | 'after' | undefined
}

type Props = {
  cards: QueuedMessageCard[]
  allCards: QueuedMessageCard[]
  reorder?: QueuedMessageReorder
  renderCard: (card: QueuedMessageCard, drag?: QueuedMessageDragPresentation) => ReactNode
}

// Consume fresh render callbacks below the memoized sortable hooks.
const QueuedMessageRenderer = createContext<{
  renderCard: Props['renderCard']
  move: QueuedMessageReorder['move']
} | null>(null)
const pointerOptions = { activationConstraint: { distance: 4 } }
// Only cards the host holds are places to move to; it does not know a sending one yet.
const queuedMessageCardPlaced = (card: QueuedMessageCard): boolean => card.hold !== 'sending'
// An automation run is not the person's message: it cannot be picked up, but theirs move past it.
const queuedMessageCardMovable = (card: QueuedMessageCard): boolean =>
  queuedMessageCardPlaced(card) && !card.automationRun

export function NativeChatQueuedMessageRows(props: Props): ReactNode {
  if (!props.reorder) {
    return props.cards.map((card) => props.renderCard(card))
  }
  // A changed membership or host cancels a drag; order publications keep stable row identities.
  const membership = props.allCards
    .map((card) => card.messageId)
    .sort()
    .join('\u0000')
  return (
    <SortableQueuedMessages
      key={`${props.reorder.scope}:${membership}`}
      {...props}
      reorder={props.reorder}
    />
  )
}

function SortableQueuedMessages({
  cards,
  reorder,
  renderCard
}: Props & { reorder: QueuedMessageReorder }): React.JSX.Element {
  const t = useTranslate()
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const sensors = useSensors(useSensor(PointerSensor, pointerOptions))
  const reorderHint = t(
    'components.native-chat.queuedMessages.reorderHint',
    'Drag to reorder, or use the Up and Down arrow keys.'
  )
  const accessibility = useMemo(
    () => ({ screenReaderInstructions: { draggable: reorderHint } }),
    [reorderHint]
  )
  const placedIds = useShallow((input: QueuedMessageCard[]) =>
    input.filter(queuedMessageCardPlaced).map((card) => card.messageId)
  )(cards)
  const [drag, setDrag] = useState<{ from: string; over: string } | null>(null)
  const fromIndex = drag ? placedIds.indexOf(drag.from) : -1
  const overIndex = drag ? placedIds.indexOf(drag.over) : -1
  const renderer = useMemo(() => ({ renderCard, move: reorder.move }), [renderCard, reorder.move])
  return (
    <QueuedMessageRenderer.Provider value={renderer}>
      <DndContext
        sensors={sensors}
        accessibility={accessibility}
        collisionDetection={closestCenter}
        onDragStart={({ active }) => setDrag({ from: String(active.id), over: String(active.id) })}
        onDragOver={({ active, over }) =>
          setDrag(over ? { from: String(active.id), over: String(over.id) } : null)
        }
        onDragCancel={() => setDrag(null)}
        onDragEnd={({ active, over }) => {
          setDrag(null)
          if (!mounted.current || !over || active.id === over.id) {
            return
          }
          const from = placedIds.indexOf(String(active.id))
          const to = placedIds.indexOf(String(over.id))
          if (from !== -1 && to !== -1) {
            void reorder.move(
              String(active.id),
              from < to ? { afterMessageId: String(over.id) } : { beforeMessageId: String(over.id) }
            )
          }
        }}
      >
        <SortableContext items={placedIds} strategy={verticalListSortingStrategy}>
          {cards.map((card) => (
            <SortableQueuedMessage
              key={card.messageId}
              card={card}
              placedIds={placedIds}
              pending={reorder.pending}
              insertion={
                card.messageId === drag?.over && fromIndex !== overIndex
                  ? fromIndex < overIndex
                    ? 'after'
                    : 'before'
                  : undefined
              }
            />
          ))}
        </SortableContext>
      </DndContext>
    </QueuedMessageRenderer.Provider>
  )
}

const SortableQueuedMessage = memo(function SortableQueuedMessage({
  card,
  placedIds,
  pending,
  insertion
}: {
  card: QueuedMessageCard
  placedIds: string[]
  pending: boolean
  insertion: QueuedMessageDragPresentation['insertion']
}): ReactNode {
  useUiLanguageRevision()
  const sortable = useSortable({
    id: card.messageId,
    // As a boolean this stops only picking the card up; others can still be dropped on it.
    disabled: !queuedMessageCardMovable(card) || pending
  })
  return (
    <QueuedMessagePresentation
      card={card}
      placedIds={placedIds}
      pending={pending}
      insertion={insertion}
      sortable={sortable}
    />
  )
})

function QueuedMessagePresentation({
  card,
  placedIds,
  pending,
  insertion,
  sortable
}: {
  card: QueuedMessageCard
  placedIds: string[]
  pending: boolean
  insertion: QueuedMessageDragPresentation['insertion']
  sortable: ReturnType<typeof useSortable>
}): ReactNode {
  const t = useTranslate()
  const renderer = useContext(QueuedMessageRenderer)
  if (!renderer) {
    throw new Error('Queued message renderer is missing')
  }
  const { setNodeRef, setActivatorNodeRef, transform, transition, attributes, listeners } = sortable
  const movable = queuedMessageCardMovable(card)
  const label = t('components.native-chat.queuedMessages.reorderMessage', 'Reorder message')
  return renderer.renderCard(card, {
    rowRef: setNodeRef,
    rowStyle: {
      transform: CSS.Translate.toString(transform),
      transition
    },
    insertion,
    grip: movable ? (
      <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/queued:opacity-100 group-has-[:focus-visible]/queued:opacity-100 [@media(hover:none)]:opacity-100">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              ref={setActivatorNodeRef}
              className="h-7 w-5 cursor-grab touch-none active:cursor-grabbing"
              {...attributes}
              {...listeners}
              aria-label={label}
              aria-keyshortcuts="ArrowUp ArrowDown"
              aria-disabled={pending}
              onKeyDown={(event) => {
                if (pending || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
                  return
                }
                event.preventDefault()
                const index = placedIds.indexOf(card.messageId)
                const neighbor = placedIds[index + (event.key === 'ArrowUp' ? -1 : 1)]
                if (neighbor) {
                  void renderer.move(
                    card.messageId,
                    event.key === 'ArrowUp'
                      ? { beforeMessageId: neighbor }
                      : { afterMessageId: neighbor }
                  )
                }
              }}
            >
              <GripVertical className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t(
              'components.native-chat.queuedMessages.reorderHint',
              'Drag to reorder, or use the Up and Down arrow keys.'
            )}
          </TooltipContent>
        </Tooltip>
      </span>
    ) : null
  })
}
