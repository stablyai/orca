import { useEffect, useState } from 'react'
import type { PluginDeclarativeProps } from '../../../../shared/plugins/declarative/plugin-declarative-catalog'

const DRAG_TYPE = 'application/x-orca-plugin-box'
// dragover cannot read drag data, so the id in flight is kept here.
let draggedId: string | null = null

const DROP_OVER_STYLE = { outline: '2px dashed var(--ring)', outlineOffset: -2 } as const

/** Drag and drop between plugin boxes: `dragId` makes a box draggable, `dropAccepts` a target. */
export function usePluginBoxDrag(
  props: PluginDeclarativeProps<'Box'>,
  onDrop: ((dragId: string) => void) | undefined
) {
  const [over, setOver] = useState(false)
  // A cancelled drag can send its dragleave to another box, so any drag's end clears the highlight.
  useEffect(() => {
    if (!over) {
      return
    }
    const clear = (): void => setOver(false)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('drop', clear, true)
    return () => {
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('drop', clear, true)
    }
  }, [over])
  const takes = (event: React.DragEvent): boolean =>
    Boolean(onDrop) &&
    event.dataTransfer.types.includes(DRAG_TYPE) &&
    draggedId !== null &&
    Boolean(props.dropAccepts?.includes(draggedId))
  const hover = (event: React.DragEvent): void => {
    if (takes(event)) {
      event.preventDefault()
      setOver(true)
    }
  }
  const style: React.CSSProperties = {
    ...(props.dragId ? { cursor: 'grab' } : undefined),
    ...(over ? DROP_OVER_STYLE : undefined)
  }
  const attributes = {
    'data-drop-over': over || undefined,
    draggable: props.dragId ? true : undefined,
    onDragStart: props.dragId
      ? (event: React.DragEvent) => {
          draggedId = props.dragId ?? null
          event.dataTransfer.setData(DRAG_TYPE, props.dragId ?? '')
          event.dataTransfer.effectAllowed = 'move'
        }
      : undefined,
    onDragEnd: props.dragId ? () => void (draggedId = null) : undefined,
    onDragEnter: onDrop ? hover : undefined,
    onDragOver: onDrop ? hover : undefined,
    onDragLeave: onDrop
      ? (event: React.DragEvent) => {
          const next = event.relatedTarget
          if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
            setOver(false)
          }
        }
      : undefined,
    onDrop: onDrop
      ? (event: React.DragEvent) => {
          setOver(false)
          if (takes(event) && draggedId !== null) {
            event.preventDefault()
            onDrop(draggedId)
            draggedId = null
          }
        }
      : undefined
  }
  return { attributes, style }
}
