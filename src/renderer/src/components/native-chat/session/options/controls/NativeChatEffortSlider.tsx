import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Popper, Presence } from 'radix-ui/internal'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { usePortalContainer } from '@/components/ui/portal-container-context'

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
  /** Named before the level in the tab shown while a level is being picked, such as the model. */
  contextLabel?: string
  disabled?: boolean
  /** A mode that overrides the level (Ultracode) is on: the level shows but reads as inactive. */
  dimmed?: boolean
  /** A write is in flight: input waits, and the picked stop holds so the thumb does not jump back. */
  busy?: boolean
  className?: string
}

/**
 * Geometry in `--spacing` units, so it follows the chat UI size like the track's h-7: the pill thumb
 * (7.5 wide) rides 0.75 in from the track on every side, and the fill wraps it by the same.
 * TRAVEL is the width the thumb cannot travel; the first and last stops sit under its centre.
 */
const TRAVEL = 'var(--spacing) * 9'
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
  'pointer-events-none absolute inset-y-0 left-0.75 w-[calc(100%-var(--spacing)*9)] transition-transform duration-180 ease-[cubic-bezier(.22,.8,.3,1)] group-data-[dragging]/effort:transition-none motion-reduce:transition-none'

const along = (fraction: number): string =>
  `calc((${TRAVEL}) / 2 + ${fraction} * (100% - ${TRAVEL}))`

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
  const thumb = useRef<HTMLSpanElement>(null)
  // The tab follows the thumb across and sits on the track's top edge, at any chat UI size.
  const tabAnchor = useRef({
    getBoundingClientRect: (): DOMRect => {
      const at = thumb.current?.getBoundingClientRect()
      const edge = track.current?.getBoundingClientRect()
      return new DOMRect(at?.left ?? 0, edge?.top ?? 0, at?.width ?? 0, edge?.height ?? 0)
    }
  })
  const portalContainer = usePortalContainer()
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
  // The tab names the level while a pointer holds the thumb or the keyboard drives it.
  const tabOpen = !off && current !== undefined && (drag !== null || keyFocus)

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
    // Measured, since the thumb and its inset scale with the chat UI size.
    const knob = thumb.current
    const travel = knob ? knob.offsetWidth + 2 * knob.offsetTop : 0
    if (!rect || rect.width <= travel) {
      return { f: 0, index: 0 }
    }
    const raw = (clientX - rect.left - travel / 2) / (rect.width - travel)
    const fraction = Math.min(1, Math.max(0, raw))
    return { f: fraction, index: Math.round(fraction * (count - 1)) }
  }

  return (
    <div className={cn('flex min-w-0 flex-1 items-center gap-2', className)}>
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
        data-held={drag ? '' : undefined}
        className={cn(
          'group/effort relative h-7 min-w-0 flex-1 touch-none select-none outline-none',
          off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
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
          // A pointer may have focused the track; keys now drive it, so the tab names the level.
          setKeyFocus(true)
          commit(next)
        }}
      >
        <span
          aria-hidden
          className={cn(
            'absolute inset-0 overflow-hidden rounded-full bg-primary/12 outline-ring outline-offset-2 transition-colors duration-150 ease-out',
            !off &&
              'group-hover/effort:bg-primary/16 group-focus-visible/effort:outline-2 group-data-[held]/effort:outline-2'
          )}
        >
          <span className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
            {/* Wraps the thumb by the inset at its right end; the track clips its far-left overhang. */}
            <span className="absolute inset-y-0 right-[calc(100%-var(--spacing)*8.25)] w-[1000%] rounded-full bg-primary" />
          </span>
        </span>
        {stops.map((stop, stopIndex) => (
          <span
            key={stop.value}
            aria-hidden
            data-effort-stop={stop.value}
            data-on={(!unplaced && fractionOf(stopIndex) <= f + 0.001) || undefined}
            className="absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/30 transition-colors duration-180 ease-out data-[on]:bg-primary-foreground/45 motion-reduce:transition-none"
            style={{ left: along(fractionOf(stopIndex)) }}
          />
        ))}
        <span aria-hidden className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
          <span
            ref={thumb}
            data-effort-thumb=""
            className={cn(
              'absolute left-0 top-0.75 grid h-5.5 w-7.5 place-items-center rounded-full bg-primary-foreground shadow-sm',
              'transition-shadow duration-180 ease-out motion-reduce:transition-none',
              !off && 'group-hover/effort:shadow-md group-data-[dragging]/effort:shadow-md'
            )}
          >
            <span className="h-2.5 w-0.5 rounded-full bg-primary/30" />
          </span>
        </span>
      </div>
      <Popper.Root>
        <Popper.Anchor virtualRef={tabAnchor} />
        {createPortal(
          <Presence.Presence present={tabOpen}>
            <Popper.Content
              side="top"
              align="center"
              // Its foot covers the ring's top edge (2px out), so the tab and the ring read as one outline.
              sideOffset={2}
              collisionPadding={8}
              updatePositionStrategy="always"
              aria-hidden
              data-effort-tab=""
              data-state={tabOpen ? 'open' : 'closed'}
              className="pointer-events-none z-[90] flex max-w-(--radix-popper-available-width) items-baseline gap-1 whitespace-nowrap rounded-t-md border-2 border-b-0 border-ring bg-popover px-2.5 pt-0.5 pb-1 text-xs font-medium text-popover-foreground animate-in fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
            >
              {contextLabel ? <span className="truncate">{contextLabel}</span> : null}
              <span className={cn(contextLabel && 'text-muted-foreground')}>
                {current ? (current.name ?? current.label) : null}
              </span>
            </Popper.Content>
          </Presence.Presence>,
          portalContainer ?? document.body
        )}
      </Popper.Root>
    </div>
  )
}
