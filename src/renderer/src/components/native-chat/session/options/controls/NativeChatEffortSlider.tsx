import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import { cn } from '@/lib/class-names'

/** `label` is the compact text beside the track; `name`, when given, is what assistive tech announces. */
export type NativeChatEffortStop = { value: string; label: string; name?: string }

type NativeChatEffortSliderProps = {
  /** Levels weakest first; empty draws the disabled track. */
  stops: readonly NativeChatEffortStop[]
  /** Stops a full-length track holds; with fewer, the track ends at its last stop and spacing stays the same. */
  spots?: number
  stepEffortRef?: Ref<StepEffort>
  value: string | undefined
  onValueChange: (value: string) => void
  ariaLabel: string
  /** Shown as the level when there are no stops. */
  emptyReason?: string
  /** The level column fits the widest of these, so the track starts at one place for every agent and level. */
  labelSizers?: readonly string[]
  /** Goes over the track with the level at its other end, rather than the level beside it. */
  heading?: string
  /** Announced when the value is not one of the stops (unknown yet, or set elsewhere). */
  unsetLabel?: string
  /** Shown as the level, and announced unless `unsetLabel` says otherwise, when the value is no stop. */
  unsetText?: string
  disabled?: boolean
  /** A mode that overrides the level (Ultracode) is on: the level shows but reads as inactive. */
  dimmed?: boolean
  /** A write is in flight: input waits, and the picked stop holds so the thumb does not jump back. */
  busy?: boolean
  className?: string
}

/** Why 22px: the thumb's width; the first and last stops sit under its centre at each end. */
const THUMB_PX = 22
const NO_SIZERS: readonly string[] = []
const KEY_STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowUp: 1,
  PageUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageDown: -1
}

// Thumb and fill glide on the compositor, so a busy main thread (a level being applied) cannot stall them.
const GLIDE =
  'pointer-events-none absolute inset-y-0 left-0 transition-transform duration-180 ease-[cubic-bezier(.22,.8,.3,1)] group-data-[dragging]/effort:transition-none motion-reduce:transition-none'

const along = (fraction: number, inset: number): string =>
  `calc(${inset}px + ${fraction} * (100% - ${THUMB_PX}px))`

export function NativeChatEffortSlider({
  stops,
  spots = 0,
  stepEffortRef,
  value,
  onValueChange,
  ariaLabel,
  emptyReason,
  labelSizers = NO_SIZERS,
  heading,
  unsetLabel,
  unsetText,
  disabled,
  dimmed,
  busy,
  className
}: NativeChatEffortSliderProps): React.JSX.Element {
  const track = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{
    pointerId: number
    value: string | undefined
    x: number
    moved: boolean
    f: number
    /** The stop values `f` was measured against; a different list snaps the thumb to the held stop. */
    stopsKey: string
  } | null>(null)
  const [picked, setPicked] = useState<{ index: number; from: string | undefined } | null>(null)
  const count = stops.length
  const stopsKey = stops.map((stop) => stop.value).join('\u0000')
  const off = disabled || count === 0
  const empty = count === 0
  const fractionOf = (index: number): number => (count <= 1 ? 0 : index / (count - 1))
  // -1: the current value is no stop, so no thumb or fill claims a level until one is picked.
  const valueIndex = stops.findIndex((stop) => stop.value === value)
  const restIndex = picked && picked.from === value && busy ? picked.index : valueIndex
  // Track the preview by value when the available levels change mid-drag.
  const dragIndex = drag ? stops.findIndex((stop) => stop.value === drag.value) : -1
  const index = dragIndex !== -1 ? dragIndex : restIndex
  const f =
    empty || index < 0
      ? 0
      : dragIndex !== -1 && drag?.moved && drag.stopsKey === stopsKey
        ? drag.f
        : fractionOf(index)
  const current = empty || index < 0 ? undefined : stops[index]
  // Why hide rather than rest at the start: a thumb on the first stop reads as that level chosen.
  const unplaced = !empty && index < 0
  // The share of the full-length track these stops cover.
  const reach = count > 1 ? (count - 1) / (Math.max(count, spots) - 1) : 1
  // Measured on the full length, so a level that keeps its spot does not glide when the track's end moves.
  const glide = {
    width: `calc((100% - ${THUMB_PX}px) / ${reach})`,
    transform: `translateX(${f * reach * 100}%)`
  }

  const commit = (next: number): void => {
    const stop = stops[next]
    if (!stop || (next === restIndex && stop.value === value && !dimmed)) {
      return
    }
    setPicked({ index: next, from: value })
    onValueChange(stop.value)
  }
  const stepIndex = (step: number): number => Math.min(count - 1, Math.max(0, restIndex + step))
  useImperativeHandle(stepEffortRef, () => (direction) => {
    if (off || busy) {
      return false
    }
    commit(stepIndex(direction))
    return true
  })
  const isDragging = (clientX: number): boolean =>
    drag !== null && (drag.moved || Math.abs(clientX - drag.x) >= 3)
  const pointAt = (clientX: number): { f: number; index: number } => {
    const rect = track.current?.getBoundingClientRect()
    if (!rect || rect.width <= THUMB_PX) {
      return { f: 0, index: 0 }
    }
    const raw = (clientX - rect.left - THUMB_PX / 2) / (rect.width - THUMB_PX)
    const fraction = Math.min(1, Math.max(0, raw))
    return { f: fraction, index: Math.round(fraction * (count - 1)) }
  }

  const levelText = current?.label ?? (empty ? undefined : unsetText) ?? '—'
  return (
    <div
      className={cn('flex min-w-0 flex-1', heading ? 'flex-col' : 'items-center gap-2', className)}
    >
      {heading ? (
        <span aria-hidden className="flex items-baseline justify-between gap-3 text-xs">
          <span className="font-medium">{heading}</span>
          <span className="truncate text-muted-foreground">{levelText}</span>
        </span>
      ) : (
        <>
          {/* Capped so a very long reported name truncates instead of squeezing the track away. */}
          <span aria-hidden className="relative grid max-w-24 shrink-0 text-xs font-medium">
            {labelSizers.map((label, sizer) => (
              <span key={sizer} className="invisible col-start-1 row-start-1 whitespace-nowrap">
                {label}
              </span>
            ))}
            <span
              className={cn(
                'col-start-1 row-start-1 truncate transition-opacity duration-180 ease-out motion-reduce:transition-none',
                // Overlaid on the sizers so a longer unknown name truncates instead of moving the track.
                labelSizers.length > 0 && 'absolute inset-0',
                off ? 'text-muted-foreground' : 'text-foreground',
                dimmed && !off && 'opacity-50'
              )}
              title={current?.label}
            >
              {levelText}
            </span>
          </span>
        </>
      )}
      <div
        ref={track}
        role="slider"
        aria-label={ariaLabel}
        aria-orientation="horizontal"
        aria-disabled={off || undefined}
        aria-valuemin={empty ? undefined : 0}
        aria-valuemax={empty ? undefined : count - 1}
        aria-valuenow={empty ? undefined : Math.max(0, index)}
        aria-valuetext={
          current ? (current.name ?? current.label) : (unsetLabel ?? unsetText ?? emptyReason)
        }
        title={empty ? (unsetLabel ?? emptyReason) : undefined}
        tabIndex={off ? undefined : 0}
        data-dragging={drag?.moved || undefined}
        // Growing by less than 1 takes that share of the free space.
        style={heading ? undefined : { flex: `${reach} 1 ${THUMB_PX}px` }}
        className={cn(
          'group/effort relative h-7 min-w-0 touch-none select-none outline-none',
          off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
          dimmed && !off && 'opacity-50',
          'transition-opacity duration-180 ease-out motion-reduce:transition-none'
        )}
        onPointerDown={(event) => {
          if (off || busy || drag || event.button !== 0) {
            return
          }
          event.preventDefault()
          event.currentTarget.focus({ preventScroll: true })
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {
            // A synthetic or already-released pointer cannot be captured; the drag still works.
          }
          const at = pointAt(event.clientX)
          setDrag({
            pointerId: event.pointerId,
            x: event.clientX,
            moved: false,
            value: stops[at.index]?.value,
            f: fractionOf(at.index),
            stopsKey
          })
        }}
        onPointerMove={(event) => {
          if (drag?.pointerId !== event.pointerId || !isDragging(event.clientX)) {
            return
          }
          const at = pointAt(event.clientX)
          setDrag({ ...drag, moved: true, value: stops[at.index]?.value, f: at.f, stopsKey })
        }}
        onPointerUp={(event) => {
          if (drag?.pointerId !== event.pointerId) {
            return
          }
          setDrag(null)
          if (off || busy) {
            return
          }
          // A fast release can outrun the last move. Keep the preview by value if the stops changed.
          const next =
            drag.stopsKey === stopsKey && isDragging(event.clientX)
              ? pointAt(event.clientX).index
              : dragIndex
          if (next !== -1) {
            commit(next)
          }
        }}
        // A cancelled or lost drag writes nothing; only its own pointer can end it.
        onPointerCancel={(event) => {
          if (drag?.pointerId === event.pointerId) {
            setDrag(null)
          }
        }}
        onLostPointerCapture={(event) => {
          if (drag?.pointerId === event.pointerId) {
            setDrag(null)
          }
        }}
        onKeyDown={(event) => {
          if (off) {
            return
          }
          if (
            busy &&
            (KEY_STEPS[event.key] !== undefined || event.key === 'Home' || event.key === 'End')
          ) {
            // The previous level is still being applied; a step now would be dropped.
            event.preventDefault()
            return
          }
          const step = KEY_STEPS[event.key]
          const next =
            step !== undefined
              ? stepIndex(step)
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? count - 1
                  : null
          if (next === null) {
            return
          }
          event.preventDefault()
          commit(next)
        }}
      >
        <span
          aria-hidden
          className={cn(
            'absolute inset-x-0 top-1.5 h-4 overflow-hidden rounded-full bg-primary/20 transition-colors duration-150 ease-out forced-colors:border forced-colors:border-[ButtonText]',
            !off && 'group-hover/effort:bg-primary/28',
            // With no thumb to carry the focus ring, the track carries the same one.
            unplaced &&
              !off &&
              'outline-ring/50 outline-offset-1 group-focus-visible/effort:outline-3 group-focus-visible/effort:ring-1 group-focus-visible/effort:ring-primary/65'
          )}
        >
          <span className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
            {/* Ends under the thumb's centre; the track clips its far-left overhang. */}
            <span className="absolute inset-y-0 right-[calc(100%-11px)] w-[1000%] rounded-full bg-primary forced-colors:bg-[Highlight]" />
          </span>
        </span>
        {stops.map((stop, stopIndex) => (
          <span
            key={stop.value}
            aria-hidden
            data-effort-stop={stop.value}
            data-on={(!unplaced && fractionOf(stopIndex) <= f + 0.001) || undefined}
            className="absolute top-3 -ml-0.5 size-1 rounded-full bg-primary/45 transition-colors duration-180 ease-out data-[on]:bg-primary-foreground/70 motion-reduce:transition-none"
            style={{ left: along(fractionOf(stopIndex), THUMB_PX / 2) }}
          />
        ))}
        <span aria-hidden className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
          <span
            data-effort-thumb=""
            className={cn(
              'absolute left-0 top-0.75 size-5.5 rounded-full bg-primary-foreground shadow-sm ring-1 ring-primary/40 outline-ring/50 outline-offset-1 forced-colors:border-2 forced-colors:border-[ButtonText]',
              'transition-[box-shadow,outline-color] duration-180 ease-out motion-reduce:transition-none',
              !off &&
                'group-hover/effort:shadow-md group-hover/effort:ring-primary/65 group-data-[dragging]/effort:shadow-md group-data-[dragging]/effort:ring-primary/65 group-focus-visible/effort:outline-3 group-focus-visible/effort:ring-primary/65'
            )}
          />
        </span>
      </div>
    </div>
  )
}
