import type { PointerEvent as ReactPointerEvent } from 'react'
import type {
  Activators,
  DragEndEvent,
  PointerActivationConstraint,
  PointerSensorOptions,
  SensorInstance,
  SensorProps
} from '@dnd-kit/core'
import { endWindowDrag } from '@/lib/workspace/ownership/window-drag-log'
import { recordTabDragPointer } from './tab-drag-pointer'
import { createEmbedderWindowFocusGuard } from '../../tab-bar/strip/tab-strip-pointer-gesture'
import {
  DEFAULT_POINTER_COORDINATES,
  getOwnerDocument,
  getPointerCoordinates,
  hasExceededDistance,
  isDelayConstraint,
  isDistanceConstraint,
  PointerSensorListenerBag,
  shouldActivateTabDragFromDistanceSample,
  subtractCoordinates,
  TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS,
  type PointerCoordinates
} from './tab-drag-pointer-constraints'

// macOS can report no button on the last move before a release, so give that release time to arrive.
const LOST_RELEASE_WAIT_MS = 100

export type TabDragPointerSensorOptions = PointerSensorOptions & {
  onWindowDrop?: (event: PointerEvent, data: unknown) => boolean
  onPointerMove?: (event: PointerEvent, data: unknown, start: PointerCoordinates) => void
  /** Return true when drag-end teardown waits for a later synchronous `completeEnd()` call. */
  onHoldEnd?: (event: DragEndEvent, completeEnd: () => void) => boolean
}

export class TabDragPointerSensor implements SensorInstance {
  static activators: Activators<TabDragPointerSensorOptions> = [
    {
      eventName: 'onPointerDown',
      handler: (
        { nativeEvent: event }: ReactPointerEvent,
        { onActivation }: TabDragPointerSensorOptions
      ): boolean => {
        if (!event.isPrimary || event.button !== 0) {
          return false
        }
        onActivation?.({ event })
        return true
      }
    }
  ]

  autoScrollEnabled = true

  private activated = false
  private ended = false
  private readonly document: Document
  private readonly initialCoordinates: PointerCoordinates
  private readonly props: SensorProps<TabDragPointerSensorOptions>
  private readonly documentListeners = new PointerSensorListenerBag()
  private readonly focusGuard: ReturnType<typeof createEmbedderWindowFocusGuard>
  private readonly pointerListeners = new PointerSensorListenerBag()
  private readonly windowListeners = new PointerSensorListenerBag()
  private overThresholdSampleCount = 0
  private timeoutId: number | null = null
  private lostReleaseTimeoutId: number | null = null

  constructor(props: SensorProps<TabDragPointerSensorOptions>) {
    this.props = props
    this.document = getOwnerDocument(props.event.target)
    this.focusGuard = createEmbedderWindowFocusGuard(this.document, { recoverGuestBlur: true })
    const pointerDownCoordinates = getPointerCoordinates(props.event)
    this.initialCoordinates = pointerDownCoordinates ?? DEFAULT_POINTER_COORDINATES
    // Why: replaces the previous gesture's pointer, which outlives it so onDragEnd can read it.
    recordTabDragPointer(pointerDownCoordinates)
    this.handleStart = this.handleStart.bind(this)
    this.handleMove = this.handleMove.bind(this)
    this.cancelLostRelease = this.cancelLostRelease.bind(this)
    this.handlePointerDown = this.handlePointerDown.bind(this)
    this.handleEnd = this.handleEnd.bind(this)
    this.handleCancel = this.handleCancel.bind(this)
    this.handleWindowBlur = this.handleWindowBlur.bind(this)
    this.handleWindowFocus = this.handleWindowFocus.bind(this)
    this.handleKeydown = this.handleKeydown.bind(this)
    this.removeTextSelection = this.removeTextSelection.bind(this)
    this.attach()
  }

  private attach(): void {
    const win = this.document.defaultView
    const { activationConstraint, bypassActivationConstraint } = this.props.options

    this.pointerListeners.add(this.document, 'pointermove', this.handleMove, { passive: false })
    this.pointerListeners.add(this.document, 'pointerup', this.handleEnd)
    this.pointerListeners.add(this.document, 'pointercancel', this.handleCancel)
    this.pointerListeners.add(this.document, 'pointerdown', this.handlePointerDown, true)
    this.windowListeners.add(win, 'resize', this.handleCancel)
    this.windowListeners.add(win, 'dragstart', preventDefault)
    this.windowListeners.add(win, 'visibilitychange', this.handleCancel)
    this.windowListeners.add(win, 'contextmenu', preventDefault)
    this.windowListeners.add(win, 'blur', this.handleWindowBlur)
    this.windowListeners.add(win, 'focus', this.handleWindowFocus)
    this.documentListeners.add(this.document, 'keydown', this.handleKeydown)

    if (!activationConstraint) {
      this.handleStart()
      return
    }
    if (
      bypassActivationConstraint?.({
        activeNode: this.props.activeNode,
        event: this.props.event,
        options: this.props.options
      })
    ) {
      this.handleStart()
      return
    }
    if (isDelayConstraint(activationConstraint)) {
      this.timeoutId = window.setTimeout(this.handleStart, activationConstraint.delay)
      this.handlePending(activationConstraint)
      return
    }
    this.handlePending(activationConstraint)
  }

  private clearLostReleaseWait(): void {
    if (this.lostReleaseTimeoutId !== null) {
      window.clearTimeout(this.lostReleaseTimeoutId)
      this.lostReleaseTimeoutId = null
    }
  }

  private detach(): void {
    this.ended = true
    this.clearLostReleaseWait()
    this.pointerListeners.removeAll()
    this.windowListeners.removeAll()
    window.setTimeout(this.documentListeners.removeAll, 50)
    if (this.timeoutId !== null) {
      window.clearTimeout(this.timeoutId)
      this.timeoutId = null
    }
  }

  private handlePending(
    constraint: PointerActivationConstraint,
    offset?: PointerCoordinates | undefined
  ): void {
    this.props.onPending(this.props.active, constraint, this.initialCoordinates, offset)
  }

  private handleStart(): void {
    if (this.activated || this.ended) {
      return
    }
    this.activated = true
    this.documentListeners.add(this.document, 'click', stopPropagation, { capture: true })
    this.removeTextSelection()
    this.documentListeners.add(this.document, 'selectionchange', this.removeTextSelection)
    this.props.onStart(this.initialCoordinates)
  }

  private cancelLostRelease(): void {
    endWindowDrag('lost_release')
    this.handleCancel()
    // The next click is a new one, not the end of this drag.
    this.documentListeners.removeAll()
  }

  private handlePointerDown(event: PointerEvent): void {
    const start = this.props.event
    // A pointer type has one primary press at a time, so a second one means the first ended.
    if (event.isPrimary && 'pointerType' in start && event.pointerType === start.pointerType) {
      this.cancelLostRelease()
    }
  }

  // WSLg can report a held mouse's motion as a pen with another id, so only a touch is told apart.
  private isOtherPointer(event: PointerEvent): boolean {
    const start = this.props.event
    if (!('pointerId' in start && 'pointerType' in start) || event.pointerId === start.pointerId) {
      return false
    }
    return !event.isPrimary || event.pointerType === 'touch' || start.pointerType === 'touch'
  }

  private handleMove(event: PointerEvent): void {
    if (this.ended || this.isOtherPointer(event)) {
      return
    }
    if ((event.buttons & 1) !== 0) {
      this.clearLostReleaseWait()
    } else if (this.activated) {
      this.lostReleaseTimeoutId ??= window.setTimeout(this.cancelLostRelease, LOST_RELEASE_WAIT_MS)
    } else {
      // Why: a press whose release never reached the page must not start a drag.
      if (event.timeStamp - this.props.event.timeStamp >= TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS) {
        this.handleCancel()
      }
      return
    }
    const coordinates = getPointerCoordinates(event)
    const { activationConstraint } = this.props.options
    if (!coordinates) {
      return
    }
    recordTabDragPointer(coordinates)
    const delta = subtractCoordinates(this.initialCoordinates, coordinates)

    if (!this.activated && activationConstraint) {
      if (isDistanceConstraint(activationConstraint)) {
        if (
          activationConstraint.tolerance != null &&
          hasExceededDistance(delta, activationConstraint.tolerance)
        ) {
          this.handleCancel()
          return
        }
        if (hasExceededDistance(delta, activationConstraint.distance)) {
          this.overThresholdSampleCount += 1
          if (
            shouldActivateTabDragFromDistanceSample({
              // Input time, so a slow render after the press can't age a stray move past the grace period.
              elapsedMs: event.timeStamp - this.props.event.timeStamp,
              overThresholdSampleCount: this.overThresholdSampleCount
            })
          ) {
            this.handleStart()
            return
          }
        } else {
          this.overThresholdSampleCount = 0
        }
      }
      if (
        isDelayConstraint(activationConstraint) &&
        hasExceededDistance(delta, activationConstraint.tolerance)
      ) {
        this.handleCancel()
        return
      }
      this.handlePending(activationConstraint, delta)
      return
    }

    if (event.cancelable) {
      event.preventDefault()
    }
    this.props.options.onPointerMove?.(
      event,
      this.props.context.current.active?.data.current,
      this.initialCoordinates
    )
    this.props.onMove(coordinates)
  }

  private handleEnd(pointer: PointerEvent): void {
    if (this.ended || this.isOtherPointer(pointer)) {
      return
    }
    this.detach()
    if (!this.activated) {
      this.props.onAbort(this.props.active)
      this.props.onEnd()
      return
    }
    const { onHoldEnd } = this.props.options
    const { active, collisions, over, scrollAdjustedTranslate } = this.props.context.current
    if (this.props.options.onWindowDrop?.(pointer, active?.data.current)) {
      this.props.onCancel()
      return
    }
    if (onHoldEnd && active && scrollAdjustedTranslate) {
      const event: DragEndEvent = {
        activatorEvent: this.props.event,
        active,
        collisions,
        delta: scrollAdjustedTranslate,
        over
      }
      if (onHoldEnd(event, this.props.onEnd)) {
        return
      }
    }
    this.props.onEnd()
  }

  private handleCancel(event?: Event): void {
    if (this.ended) {
      return
    }
    if (event) {
      endWindowDrag(event.type === 'keydown' ? 'escape' : event.type)
    }
    this.detach()
    if (!this.activated) {
      this.props.onAbort(this.props.active)
    }
    this.props.onCancel()
  }

  private handleWindowBlur(event: FocusEvent): void {
    if (this.focusGuard.onWindowBlur(event)) {
      return
    }
    this.handleCancel(event)
  }

  private handleWindowFocus(event: FocusEvent): void {
    if (this.focusGuard.onWindowFocus(event)) {
      return
    }
    this.handleCancel(event)
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (event.code === 'Escape') {
      this.handleCancel(event)
    }
  }

  private removeTextSelection(): void {
    this.document.getSelection()?.removeAllRanges()
  }
}

function preventDefault(event: Event): void {
  event.preventDefault()
}

function stopPropagation(event: Event): void {
  event.stopPropagation()
}
