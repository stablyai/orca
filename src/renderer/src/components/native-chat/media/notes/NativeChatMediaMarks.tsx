import { useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { NativeChatMediaReadNote } from './NativeChatMediaNoteBubble'
import {
  layOutNativeChatNoteBadges,
  NATIVE_CHAT_NOTE_BADGE_HEIGHT,
  type NativeChatNoteBadge
} from './native-chat-note-badges'
import { showNativeChatNoteMark } from './native-chat-media-note-bubble-place'
import { useTranslate } from '@/i18n/use-translate'
import {
  moveNativeChatNoteMark,
  nativeChatNoteMarkFromDrag,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from './native-chat-media-notes'

type Point = { x: number; y: number }

// Fixed blue that also marks the image the agent receives, so it reads the same in both themes. The
// target reaches 4px past the number.
const BADGE =
  'absolute flex h-5 items-center justify-center rounded-full border-2 border-media-note-foreground bg-media-note text-2xs font-semibold text-media-note-foreground ring-1 ring-media-note-edge after:absolute after:-inset-1.5 after:rounded-full'
// Two-tone ring: fixed dark edge and fixed light halo, visible on light and dark media alike.
const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-media-note-edge focus-visible:outline-offset-1 focus-visible:ring-4 focus-visible:ring-media-note-halo'

/** The strips along a box's edges, 10px wide. */
const BOX_EDGES = [
  '-inset-x-1.5 -top-1.5 h-2.5',
  '-inset-x-1.5 -bottom-1.5 h-2.5',
  '-inset-y-1.5 -left-1.5 w-2.5',
  '-inset-y-1.5 -right-1.5 w-2.5'
]

/** Numbered pins and boxes over the media, sized with it so zoom never moves a mark or scales its badge. */
export function NativeChatMediaMarks({
  notes,
  pending,
  size,
  selectedId,
  annotating,
  movable,
  onPlace,
  onOpen,
  onMove
}: {
  notes: readonly NativeChatMediaNote[]
  pending: NativeChatMediaNote | null
  /** The picture as shown, in pixels. */
  size: { width: number; height: number }
  selectedId: string | null
  /** The picture takes clicks: to make a note, or to close the list over it. */
  annotating: boolean
  /** Notes can change, so a number can be dragged. */
  movable: boolean
  onPlace: (mark: NativeChatNoteMark) => void
  onOpen: (id: string) => void
  onMove: (id: string, mark: NativeChatNoteMark) => void
}): React.JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ start: Point; startPx: Point } | null>(null)
  const moveDragRef = useRef<{
    note: NativeChatMediaNote
    start: Point
    startPx: Point
    moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const [ghost, setGhost] = useState<NativeChatNoteMark | null>(null)
  // The note pointed at, else the one focused; kept here, so pointing never renders the viewer.
  const [pointedId, setPointedId] = useState<string | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [dragging, setDragging] = useState<{ id: string; mark: NativeChatNoteMark } | null>(null)
  const relative = (event: { clientX: number; clientY: number }): Point => {
    const box = layerRef.current!.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))
    }
  }
  const minDrag = (): number =>
    5 / Math.max(1, layerRef.current?.getBoundingClientRect().width ?? 1)
  const all = (pending ? [...notes, pending] : notes).map((note) =>
    dragging?.id === note.id ? { ...note, mark: dragging.mark } : note
  )
  const badges = layOutNativeChatNoteBadges(all, size)
  // A number removed under the pointer never says it left.
  const gone = (id: string | null): boolean => !!id && !notes.some((note) => note.id === id)
  if (gone(pointedId)) {
    setPointedId(null)
  }
  if (gone(focusedId)) {
    setFocusedId(null)
  }
  const readingId = selectedId || ghost || dragging ? null : (pointedId ?? focusedId)
  const reading = notes.find((note) => note.id === readingId)
  return (
    <div
      ref={layerRef}
      data-native-chat-note-layer=""
      // Annotating, the media takes clicks and drags; pan stays on the wheel and Alt-drag. Keyboard
      // focus and Enter belong to the viewport around it.
      className={cn('absolute inset-0', annotating && 'cursor-crosshair')}
      onPointerDown={(event) => {
        // An Alt press is a pan: it goes on to the viewport rather than placing a mark.
        if (
          !annotating ||
          event.button !== 0 ||
          event.altKey ||
          event.target !== layerRef.current
        ) {
          return
        }
        event.stopPropagation()
        event.currentTarget.setPointerCapture(event.pointerId)
        dragRef.current = {
          start: relative(event),
          startPx: { x: event.clientX, y: event.clientY }
        }
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current
        if (!drag) {
          return
        }
        event.stopPropagation()
        if (Math.hypot(event.clientX - drag.startPx.x, event.clientY - drag.startPx.y) >= 5) {
          setGhost(nativeChatNoteMarkFromDrag(drag.start, relative(event), minDrag()))
        }
      }}
      onPointerUp={(event) => {
        const drag = dragRef.current
        if (!drag) {
          return
        }
        event.stopPropagation()
        dragRef.current = null
        setGhost(null)
        onPlace(nativeChatNoteMarkFromDrag(drag.start, relative(event), minDrag()))
      }}
      onPointerCancel={() => {
        dragRef.current = null
        setGhost(null)
      }}
    >
      <NoteNumberLines badges={badges} />
      {all.map((note, index) => {
        return (
          <NoteMark
            key={note.id}
            note={note}
            badge={badges[index]!}
            unadded={note.id === pending?.id}
            selected={note.id === selectedId || note.id === reading?.id}
            onPoint={(on) => setPointedId(on ? note.id : null)}
            onFocusRead={(on) => setFocusedId(on ? note.id : null)}
            movable={movable}
            onOpen={() => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false
                return
              }
              // Its words stay closed after it, until the pointer comes back.
              setPointedId(null)
              onOpen(note.id)
            }}
            onMove={(dx, dy) => onMove(note.id, moveNativeChatNoteMark(note.mark, dx, dy))}
            onPointerDown={(event) => {
              event.stopPropagation()
              suppressClickRef.current = false
              if (!movable || event.button !== 0 || event.altKey) {
                return
              }
              event.currentTarget.setPointerCapture(event.pointerId)
              moveDragRef.current = {
                note,
                start: relative(event),
                startPx: { x: event.clientX, y: event.clientY },
                moved: false
              }
            }}
            onPointerMove={(event) => {
              const drag = moveDragRef.current
              if (!drag || drag.note.id !== note.id) {
                return
              }
              event.stopPropagation()
              if (
                !drag.moved &&
                Math.hypot(event.clientX - drag.startPx.x, event.clientY - drag.startPx.y) < 5
              ) {
                return
              }
              drag.moved = true
              const point = relative(event)
              setDragging({
                id: note.id,
                mark: moveNativeChatNoteMark(
                  drag.note.mark,
                  point.x - drag.start.x,
                  point.y - drag.start.y
                )
              })
            }}
            onPointerUp={(event) => {
              const drag = moveDragRef.current
              if (!drag || drag.note.id !== note.id) {
                return
              }
              event.stopPropagation()
              moveDragRef.current = null
              setDragging(null)
              if (drag.moved) {
                suppressClickRef.current = true
                const point = relative(event)
                onMove(
                  note.id,
                  moveNativeChatNoteMark(
                    drag.note.mark,
                    point.x - drag.start.x,
                    point.y - drag.start.y
                  )
                )
              }
            }}
            onPointerCancel={() => {
              if (moveDragRef.current?.note.id === note.id) {
                moveDragRef.current = null
                setDragging(null)
              }
            }}
          />
        )
      })}
      {reading ? <NativeChatMediaReadNote key={reading.id} note={reading} /> : null}
      {ghost?.kind === 'box' ? (
        <div
          aria-hidden
          className="pointer-events-none absolute border-2 border-dashed border-media-note-halo bg-media-note/10"
          style={boxStyle(ghost)}
        />
      ) : null}
    </div>
  )
}

/** Ties each number pushed aside by its neighbors to its spot. */
function NoteNumberLines({
  badges
}: {
  badges: readonly NativeChatNoteBadge[]
}): React.JSX.Element | null {
  const moved = badges.filter((badge) => badge.moved)
  return moved.length === 0 ? null : (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible">
      {moved.map(({ id, x, y, spot }) => (
        <g key={id} className="stroke-media-note">
          <path
            d={`M${spot.x} ${spot.y}L${x} ${y}`}
            className="stroke-media-note-foreground stroke-4"
          />
          <path d={`M${spot.x} ${spot.y}L${x} ${y}`} className="stroke-2" />
          <circle cx={spot.x} cy={spot.y} r={3} className="fill-media-note" />
        </g>
      ))}
    </svg>
  )
}

function boxStyle(mark: Extract<NativeChatNoteMark, { kind: 'box' }>): React.CSSProperties {
  return {
    left: `${mark.x * 100}%`,
    top: `${mark.y * 100}%`,
    width: `${mark.width * 100}%`,
    height: `${mark.height * 100}%`
  }
}

function NoteMark({
  note,
  badge,
  unadded,
  selected,
  movable,
  onPoint,
  onFocusRead,
  onOpen,
  onMove,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel
}: {
  note: NativeChatMediaNote
  badge: NativeChatNoteBadge
  unadded: boolean
  selected: boolean
  movable: boolean
  onPoint: (on: boolean) => void
  onFocusRead: (on: boolean) => void
  onOpen: () => void
  onMove: (dx: number, dy: number) => void
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  onPointerMove: (event: React.PointerEvent<HTMLElement>) => void
  onPointerUp: (event: React.PointerEvent<HTMLElement>) => void
  onPointerCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = unadded
    ? t('components.native-chat.notes.markUnadded', 'Note {{number}}, not added yet', {
        number: note.number
      })
    : t('components.native-chat.notes.markLabel', 'Note {{number}}: {{text}}', {
        number: note.number,
        text: note.text
      })
  // The number and its box's edges are pointed at, dragged and opened alike.
  const pointed = {
    onPointerEnter: (event: React.PointerEvent) => onPoint(event.pointerType === 'mouse'),
    onPointerLeave: () => onPoint(false),
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation()
      onOpen()
    }
  }
  const keyed = {
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      // Back from its own box: nothing opens over the picture, and arrows still pan it.
      if (event.relatedTarget?.closest('[data-native-chat-note-box]')) {
        event.currentTarget.dataset.quiet = ''
      } else if (event.currentTarget.matches(':focus-visible')) {
        showNativeChatNoteMark(event.currentTarget, note)
        onFocusRead(true)
      }
    },
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      delete event.currentTarget.dataset.quiet
      onFocusRead(false)
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      const step = event.shiftKey ? 0.1 : 0.01
      const moves: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step]
      }
      const move = moves[event.key]
      if (move && movable && event.currentTarget.dataset.quiet === undefined) {
        event.preventDefault()
        event.stopPropagation()
        onMove(...move)
      }
    }
  }
  const ring = selected
    ? 'outline-2 outline-media-note-edge outline-offset-1 ring-4 ring-media-note-selected'
    : ''
  const grab = movable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
  return (
    <>
      {note.mark.kind === 'box' ? (
        // Only its edges take the pointer: a new spot can be picked inside it.
        <div
          className={cn(
            'pointer-events-none absolute rounded-xs border-2 border-media-note bg-media-note/15 ring-1 ring-inset ring-media-note-foreground',
            ring
          )}
          style={boxStyle(note.mark)}
        >
          {BOX_EDGES.map((edge) => (
            <span
              key={edge}
              {...pointed}
              className={cn('pointer-events-auto absolute', edge, grab)}
            />
          ))}
        </div>
      ) : null}
      <button
        type="button"
        aria-label={label}
        data-native-chat-note={note.id}
        {...pointed}
        {...keyed}
        className={cn(
          BADGE,
          // Its tip points at the spot below left of it.
          note.mark.kind === 'pin' && !badge.moved && 'rounded-bl-[3px]',
          grab,
          ring,
          FOCUS_RING
        )}
        style={{
          left: badge.x - badge.width / 2,
          top: badge.y - NATIVE_CHAT_NOTE_BADGE_HEIGHT / 2,
          width: badge.width
        }}
      >
        {note.number}
      </button>
    </>
  )
}
