import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import {
  BUMP,
  THUMB_GROW,
  THUMB_INSET,
  effortBumpFit,
  effortShellPath
} from './native-chat-effort-slider-shell'

/** `label` is the compact text beside the track; `name`, when given, is what assistive tech announces. */
export type NativeChatEffortStop = { value: string; label: string; name?: string }

type NativeChatEffortSliderProps = {
  /** Levels weakest first; empty draws the disabled track. */
  stops: readonly NativeChatEffortStop[]
  value: string | undefined
  onValueChange: (value: string) => void
  ariaLabel: string
  /** Shown as the level when there are no stops. */
  emptyReason?: string
  /** The level column fits the widest of these, so the track starts at one place for every agent and level. */
  labelSizers: readonly string[]
  /** Announced when the value is not one of the stops (unknown yet, or set elsewhere). */
  unsetLabel?: string
  /** Shown as the level, and announced unless `unsetLabel` says otherwise, when the value is no stop. */
  unsetText?: string
  /** Named before the level in the label that rises out of the track while a level is picked. */
  contextLabel?: string
  disabled?: boolean
  /** A mode that overrides the level (Ultracode) is on: the level shows but reads as inactive. */
  dimmed?: boolean
  /** A write is in flight: input waits, and the picked stop holds so the thumb does not jump back. */
  busy?: boolean
  className?: string
}

const KEY_STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowUp: 1,
  PageUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageDown: -1
}

/** Until the track is measured; h-7 at the default chat UI size. */
const DEFAULT_TRACK = { width: 0, height: 28 }

// Thumb and fill glide on the compositor, so a busy main thread (a level being applied) cannot stall
// them. The layer travels the track less one track height: stops sit a half height in from each end.
const GLIDE =
  'pointer-events-none absolute inset-y-0 left-0 w-[calc(100%-var(--spacing)*7)] transition-transform duration-180 ease-[cubic-bezier(.22,.8,.3,1)] group-data-[dragging]/effort:transition-none motion-reduce:transition-none'

// The outline morphs between flat and risen; it follows a held drag at once.
const MORPH =
  'transition-[d] duration-220 ease-[cubic-bezier(.22,1,.36,1)] group-data-[dragging]/effort:duration-0 motion-reduce:transition-none'

const along = (fraction: number): string =>
  `calc(var(--spacing) * 3.5 + ${fraction} * (100% - var(--spacing) * 7))`

export function NativeChatEffortSlider({
  stops,
  value,
  onValueChange,
  ariaLabel,
  emptyReason,
  labelSizers,
  unsetLabel,
  unsetText,
  contextLabel,
  disabled,
  dimmed,
  busy,
  className
}: NativeChatEffortSliderProps): React.JSX.Element {
  const track = useRef<HTMLDivElement>(null)
  const fullSizer = useRef<HTMLSpanElement>(null)
  const levelSizer = useRef<HTMLSpanElement>(null)
  const [size, setSize] = useState(DEFAULT_TRACK)
  const [labelSize, setLabelSize] = useState({ full: 0, level: 0 })
  const [keyFocus, setKeyFocus] = useState(false)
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
  // The held stop is found by value, so preview and release agree even if the stops change.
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
  const glide = { transform: `translateX(${f * 100}%)` }
  // The label rises while a pointer holds the thumb or the keyboard drives it.
  const open = !off && current !== undefined && (drag !== null || keyFocus)

  // Layout sizes, not getBoundingClientRect(): that includes a popover's entrance scale, which a
  // ResizeObserver never reports changing, so the outline would stay drawn at the scaled size.
  // One pixel over `offsetWidth`, which rounds down, so the label never truncates by a fraction.
  const measureLabel = (): void => {
    const level = levelSizer.current ? levelSizer.current.offsetWidth + 1 : 0
    if (level > 1) {
      setLabelSize({ full: (fullSizer.current?.offsetWidth ?? 0) + 1, level })
    }
  }
  useLayoutEffect(() => {
    const element = track.current
    if (!element) {
      return
    }
    const measure = (width: number, height: number): void => {
      if (width > 0 && height > 0) {
        setSize({ width, height })
      }
    }
    measure(element.offsetWidth, element.offsetHeight)
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    // A chat UI size change resizes the track and the label's text together.
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.borderBoxSize?.[0]
      measure(box?.inlineSize ?? element.offsetWidth, box?.blockSize ?? element.offsetHeight)
      measureLabel()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const labelText = current ? `${contextLabel ?? ''}\u0000${current.name ?? current.label}` : ''
  const measured = size.width > 0
  useLayoutEffect(measureLabel, [labelText, measured])

  // Geometry in pixels from the measured track; the thumb is a circle at rest and stretches while held.
  const h = size.height
  const pad = h * THUMB_INSET
  const restWidth = h - 2 * pad
  const held = drag !== null
  const thumbWidth = held ? restWidth * THUMB_GROW : restWidth
  // Stretching grows away from the near end, so the thumb never pokes past either cap.
  const thumbLeft = pad - (thumbWidth - restWidth) * f
  const fillRight = thumbLeft + thumbWidth + pad
  const travel = Math.max(0, size.width - h)
  const thumbX = f * travel + thumbLeft
  const fit = effortBumpFit(size, labelSize)
  const shell = size.width > 0 ? effortShellPath(size, thumbX + thumbWidth / 2, fit, open) : null
  const tickClass = (stopIndex: number): string => {
    const x = h / 2 + fractionOf(stopIndex) * travel
    const onThumb =
      size.width > 0
        ? x >= thumbX + 0.5 && x <= thumbX + thumbWidth - 0.5
        : stopIndex === index && !unplaced
    const onFill = !unplaced && x <= f * travel + fillRight
    if (onThumb) {
      return 'bg-primary/45'
    }
    if (stopIndex === index && !unplaced) {
      return onFill ? 'bg-primary-foreground/70' : 'bg-primary'
    }
    return onFill ? 'bg-primary-foreground/40' : 'bg-primary/25'
  }

  const commit = (next: number): void => {
    const stop = stops[next]
    if (!stop || (next === restIndex && stop.value === value && !dimmed)) {
      return
    }
    setPicked({ index: next, from: value })
    onValueChange(stop.value)
  }
  const pointAt = (clientX: number): { f: number; index: number } => {
    const rect = track.current?.getBoundingClientRect()
    if (!rect || rect.width <= rect.height) {
      return { f: 0, index: 0 }
    }
    const raw = (clientX - rect.left - rect.height / 2) / (rect.width - rect.height)
    const fraction = Math.min(1, Math.max(0, raw))
    return { f: fraction, index: Math.round(fraction * (count - 1)) }
  }

  const shellStyle: React.CSSProperties & { d?: string } = shell ? { d: `path("${shell.d}")` } : {}

  return (
    <div className={cn('flex min-w-0 flex-1 items-center gap-2', className)}>
      {/* Capped so a very long reported name truncates instead of squeezing the track away. */}
      <span aria-hidden className="relative grid max-w-24 shrink-0 text-xs font-medium">
        {labelSizers.map((sizer, sizerIndex) => (
          <span key={sizerIndex} className="invisible col-start-1 row-start-1 whitespace-nowrap">
            {sizer}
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
        >
          {current?.label ?? (empty ? undefined : unsetText) ?? '—'}
        </span>
      </span>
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
        className={cn(
          'group/effort relative isolate h-7 min-w-0 flex-1 touch-none select-none outline-none',
          off ? 'cursor-not-allowed opacity-50' : 'cursor-grab data-[dragging]:cursor-grabbing',
          dimmed && !off && 'opacity-50',
          'transition-opacity duration-180 ease-out motion-reduce:transition-none'
        )}
        onFocus={() => setKeyFocus(isKeyboardOrVirtualFocus())}
        onBlur={() => setKeyFocus(false)}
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
          if (
            drag?.pointerId !== event.pointerId ||
            (!drag.moved && Math.abs(event.clientX - drag.x) < 3)
          ) {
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
          // Commit the level the user saw, by value: the stops may have changed under a held drag.
          // A disabled slider writes nothing, and a level applied by key mid-drag is still landing.
          const next = stops.findIndex((stop) => stop.value === drag.value)
          if (!off && !busy && next !== -1) {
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
              ? Math.min(count - 1, Math.max(0, restIndex + step))
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? count - 1
                  : null
          if (next === null) {
            return
          }
          event.preventDefault()
          // A pointer may have focused the track; keys now drive it, so the label rises.
          setKeyFocus(true)
          commit(next)
        }}
      >
        <span
          aria-hidden
          className={cn(
            'absolute inset-0 overflow-hidden rounded-full outline-ring outline-offset-[1.5px] group-focus-visible/effort:outline-[1.5px]',
            // Drawn by the outline below once the track is measured.
            !shell && 'bg-primary/10'
          )}
        >
          <span className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
            {/* Wraps the thumb by its inset; the track clips its far-left overhang. */}
            <span
              className="absolute inset-y-0 w-[1000%] rounded-full bg-primary transition-[right] duration-180 ease-out motion-reduce:transition-none"
              style={{ right: `calc(100% - ${fillRight}px)` }}
            />
          </span>
        </span>
        {shell ? (
          <svg
            aria-hidden
            className="pointer-events-none absolute left-0 -z-10 overflow-visible"
            style={{ top: -h * BUMP }}
            width={size.width}
            height={h * (1 + BUMP)}
            viewBox={`0 0 ${size.width} ${h * (1 + BUMP)}`}
          >
            {/* Opaque, so a divider or row above never shows through the risen bump, and the bump
                and the track stay one color on glass surfaces. */}
            <path className={cn(MORPH, 'fill-popover')} style={shellStyle} />
            <path
              className={cn(MORPH, 'fill-primary/10 stroke-primary/8')}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              style={shellStyle}
            />
          </svg>
        ) : null}
        <span aria-hidden className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
          <span
            data-effort-thumb=""
            className="absolute rounded-full bg-primary-foreground shadow-sm transition-[left,width] duration-180 ease-out motion-reduce:transition-none"
            style={{ left: thumbLeft, top: pad, width: thumbWidth, height: restWidth }}
          />
        </span>
        {/* Over the thumb: the stop under it doubles as its grip. Taller ticks for stronger levels. */}
        {stops.map((stop, stopIndex) => (
          <span
            key={stop.value}
            aria-hidden
            data-effort-stop={stop.value}
            data-on={(!unplaced && fractionOf(stopIndex) <= f + 0.001) || undefined}
            className={cn(
              'absolute top-1/2 w-[1.5px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors duration-180 ease-out motion-reduce:transition-none',
              tickClass(stopIndex)
            )}
            style={{
              left: along(fractionOf(stopIndex)),
              height: h * (0.17 + (0.17 * stopIndex) / Math.max(1, count - 1))
            }}
          />
        ))}
        {shell && current ? (
          <>
            {/* Unseen copies that say how wide the label is with and without the model. */}
            <span
              aria-hidden
              className="pointer-events-none invisible absolute top-0 left-0 flex gap-1 whitespace-nowrap text-2xs font-medium"
            >
              <span ref={fullSizer} className="flex gap-1">
                {contextLabel ? <span>{contextLabel}</span> : null}
                <span ref={levelSizer}>{current.name ?? current.label}</span>
              </span>
            </span>
            {/* It surfaces once the bump has begun to rise, and fades before the bump folds. */}
            <span
              aria-hidden
              data-effort-label=""
              data-state={open ? 'open' : 'closed'}
              className="pointer-events-none absolute flex -translate-x-1/2 items-center whitespace-nowrap text-2xs font-medium opacity-0 blur-[2px] transition-[opacity,filter] duration-90 ease-out data-[state=open]:opacity-100 data-[state=open]:blur-none data-[state=open]:delay-80 data-[state=open]:duration-130 motion-reduce:transition-none"
              style={{
                left: shell.labelX,
                top: -h * BUMP,
                height: h * BUMP,
                maxWidth: fit.labelMax
              }}
            >
              <span
                key={labelText}
                className="flex min-w-0 gap-1 animate-in fade-in-0 duration-200"
              >
                {contextLabel && fit.showModel ? (
                  <span className="shrink-0 text-foreground">{contextLabel}</span>
                ) : null}
                <span
                  className={cn(
                    'truncate',
                    contextLabel && fit.showModel ? 'text-muted-foreground' : 'text-foreground'
                  )}
                >
                  {current.name ?? current.label}
                </span>
              </span>
            </span>
          </>
        ) : null}
      </div>
    </div>
  )
}
