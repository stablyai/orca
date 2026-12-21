import { useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  DndContext,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useSensor,
  useSensors
} from '@dnd-kit/core'
import { GripVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  chatGridSize,
  useWorkspaceChatSplitStore,
  type WorkspaceChatSplit
} from './workspace-chat-split'

export function moveChat(split: WorkspaceChatSplit, from: number, to: number): boolean {
  if (
    split.expanded ||
    from === to ||
    !split.panes[from] ||
    !split.panes[to] ||
    useWorkspaceChatSplitStore.getState().split !== split
  ) {
    return false
  }
  const panes = split.panes.slice()
  panes.splice(from, 1)
  panes.splice(to, 0, split.panes[from]!)
  useWorkspaceChatSplitStore.setState({ split: { ...split, panes } })
  return true
}

export function ChatPaneReorder({
  split,
  children
}: {
  split: WorkspaceChatSplit
  children: ReactNode
}) {
  const t = useTranslate()
  const hint = t('workspaceChatSplit.moveHint', 'Drag to reorder or use the arrow keys')
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const source = useRef<WorkspaceChatSplit | null>(null)
  useLayoutEffect(
    () => () => {
      source.current = null
    },
    [split]
  )
  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      accessibility={{ screenReaderInstructions: { draggable: hint } }}
      collisionDetection={pointerWithin}
      onDragStart={() => {
        source.current = split
      }}
      onDragCancel={() => {
        source.current = null
      }}
      onDragEnd={({ active, over }) => {
        if (source.current === split && over) {
          moveChat(split, Number(active.id) - 1, Number(over.id) - 1)
        }
        source.current = null
      }}
    >
      {children}
    </DndContext>
  )
}

export function ChatGrip({
  split,
  index,
  name
}: {
  split: WorkspaceChatSplit
  index: number
  name: string
}) {
  const t = useTranslate()
  const { attributes, listeners, setNodeRef, isDragging, node } = useDraggable({ id: index + 1 })
  const moved = useRef(false)
  useLayoutEffect(() => {
    if (moved.current) {
      moved.current = false
      node.current?.focus({ preventScroll: true })
    }
  }, [index, node])
  const hint = t('workspaceChatSplit.moveHint', 'Drag to reorder or use the arrow keys')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          ref={setNodeRef}
          {...attributes}
          {...listeners}
          className="h-8 w-5 cursor-grab touch-none active:cursor-grabbing @max-[3rem]/chat-pane:hidden"
          aria-label={t(
            'workspaceChatSplit.move',
            'Move {{name}}, position {{position}} of {{total}}',
            { name, position: index + 1, total: split.panes.length }
          )}
          aria-description={hint}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          onKeyDown={(event) => {
            if (isDragging || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
              return
            }
            const { columns, rows } = chatGridSize(split.layout, split.panes.length)
            const stride = rows === 1 ? 1 : columns
            const steps: Record<string, number> = {
              ArrowLeft: -1,
              ArrowRight: 1,
              ArrowUp: -stride,
              ArrowDown: stride
            }
            const step = steps[event.key]
            if (typeof step === 'number') {
              event.preventDefault()
              event.stopPropagation()
              moved.current = moveChat(split, index, index + step)
            }
          }}
        >
          <GripVertical className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}
