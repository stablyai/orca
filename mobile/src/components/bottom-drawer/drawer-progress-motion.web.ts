import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAnimatedReaction, type SharedValue } from 'react-native-reanimated'
import { pageMotionTiming, type PageMotionTiming } from '../motion/page-motion.web'
import {
  animateDrawerProgress,
  stopDrawerProgressAnimation,
  type DrawerProgressSpec
} from './drawer-progress-reanimated'
import { bottomDrawerScrim, bottomDrawerTravel } from './bottom-drawer-drag-motion'

// Reanimated is a JS-thread loop on pages, so the sheet's style jumps to its target and WAAPI layers
// on the anchor and backdrop ease from where it was, set in a microtask after Reanimated's write.

type Move = { to: number; spec: DrawerProgressSpec; onDone?: () => void }
/** `shift` is how far from its end the move began, as a share of the travel. */
type Layer = { sheet: Animation; backdrop: Animation; shift: number; move: Move }

type Drawer = {
  progress: SharedValue<number>
  fade: SharedValue<number>
  sheet: HTMLElement
  backdrop: HTMLElement
  geometry: () => { travel: number; sheetHeight: number }
  /** How far the keyboard holds the sheet up. */
  lift: SharedValue<number>
  /** The progress the sheet's own style shows. */
  drawn: number
  layer: Layer | null
  /** What the queued microtask applies: a move, or a stop (null) that drops the layer. */
  next: Move | null
  queued: boolean
  disposed: boolean
}

const drawers = new WeakMap<SharedValue<number>, Drawer>()

function offsetOf(progress: number, travel: number): number {
  return (1 - Math.max(progress, 0)) * travel
}

/** Pixels below the open position the sheet shows now, layer included. */
function liveOffset(drawer: Drawer, travel: number): number {
  const base = offsetOf(drawer.drawn, travel)
  const timing = drawer.layer?.sheet.effect?.getComputedTiming()
  const eased = timing?.progress ?? 1
  return drawer.layer === null ? base : base + drawer.layer.shift * travel * (1 - eased)
}

function cancelLayer(drawer: Drawer): void {
  drawer.layer?.sheet.cancel()
  drawer.layer?.backdrop.cancel()
  drawer.layer = null
}

function timingFor(spec: DrawerProgressSpec, from: number, to: number): PageMotionTiming {
  if ('curve' in spec) {
    return pageMotionTiming(spec)
  }
  // Page springs take speed in fractions of the distance left per second.
  const distance = to - from
  const velocity = Math.abs(distance) > 1e-3 ? spec.velocity / distance : 0
  return pageMotionTiming({ spring: { ...spec.spring, velocity } })
}

/** The backdrop's opacity is the sheet's visible share, so it bends where that clamps. */
function scrimKeyframes(
  fromOffset: number,
  toOffset: number,
  travel: number,
  sheetHeight: number,
  fade: number
): Keyframe[] {
  const opacityAt = (offset: number) =>
    fade * bottomDrawerScrim(travel > 0 ? 1 - offset / travel : 1, travel, sheetHeight)
  const keyframes: Keyframe[] = [{ opacity: opacityAt(fromOffset), offset: 0 }]
  const span = toOffset - fromOffset
  const bends = span === 0 ? [] : [0, sheetHeight].map((at) => (at - fromOffset) / span)
  for (const at of bends.filter((point) => point > 0 && point < 1).sort((a, b) => a - b)) {
    keyframes.push({ opacity: opacityAt(fromOffset + span * at), offset: at })
  }
  keyframes.push({ opacity: opacityAt(toOffset), offset: 1 })
  return keyframes
}

function sheetKeyframes(shift: number): Keyframe[] {
  return [{ transform: `translateY(${shift}px)` }, { transform: 'translateY(0px)' }]
}

function setKeyframes(animation: Animation, keyframes: Keyframe[]): void {
  if (animation.effect instanceof KeyframeEffect) {
    animation.effect.setKeyframes(keyframes)
  }
}

/** Redraws a running move for a sheet that changed size, on the timeline it already has. */
function refitLayer(drawer: Drawer | undefined): void {
  if (!drawer?.layer) {
    return
  }
  const { travel, sheetHeight } = drawer.geometry()
  const end = offsetOf(drawer.drawn, travel)
  const shift = drawer.layer.shift * travel
  setKeyframes(drawer.layer.sheet, sheetKeyframes(shift))
  setKeyframes(
    drawer.layer.backdrop,
    scrimKeyframes(end + shift, end, travel, sheetHeight, drawer.fade.value)
  )
}

/** Ends a close as the sheet leaves the screen: the rest of its curve shows nothing and holds the page's taps. */
function finishOnceGone(drawer: Drawer, layer: Layer): void {
  if (drawer.layer !== layer) {
    return
  }
  const { travel, sheetHeight } = drawer.geometry()
  if (liveOffset(drawer, travel) >= sheetHeight + drawer.lift.value) {
    cancelLayer(drawer)
    layer.move.onDone?.()
    return
  }
  requestAnimationFrame(() => finishOnceGone(drawer, layer))
}

// Runs in a microtask queued after Reanimated's, so the sheet's new style is already written.
function applyNext(drawer: Drawer): void {
  drawer.queued = false
  if (drawer.disposed) {
    return
  }
  const { travel, sheetHeight } = drawer.geometry()
  const before = liveOffset(drawer, travel)
  const move = drawer.next
  drawer.next = null
  drawer.drawn = drawer.progress.value
  cancelLayer(drawer)
  if (move === null) {
    return
  }
  const after = offsetOf(drawer.drawn, travel)
  // Already there, as when a dismissed sheet's visible flips: done now, as Reanimated answers.
  if (Math.abs(before - after) < 0.5) {
    move.onDone?.()
    return
  }
  const from = travel > 0 ? 1 - before / travel : drawer.drawn
  let sheet: Animation | null = null
  try {
    const timing = { ...timingFor(move.spec, from, move.to), fill: 'both' } as const
    sheet = drawer.sheet.animate(sheetKeyframes(before - after), timing)
    const backdrop = drawer.backdrop.animate(
      scrimKeyframes(before, after, travel, sheetHeight, drawer.fade.value),
      timing
    )
    const layer: Layer = { sheet, backdrop, shift: (before - after) / travel, move }
    drawer.layer = layer
    // The sheet's style already holds the end, so letting go of the layer shows no change.
    sheet.onfinish = () => {
      if (drawer.layer === layer) {
        cancelLayer(drawer)
        layer.move.onDone?.()
      }
    }
    if (move.to === 0) {
      requestAnimationFrame(() => finishOnceGone(drawer, layer))
    }
  } catch (error) {
    // The style is already at the end; a missed onDone would strand the sheet's Modal over the page.
    sheet?.cancel()
    cancelLayer(drawer)
    move.onDone?.()
    throw error
  }
}

function queue(drawer: Drawer): void {
  if (!drawer.queued) {
    drawer.queued = true
    queueMicrotask(() => applyNext(drawer))
  }
}

/** Moves the drawer's progress to `to` from wherever it is; `onDone` runs only if it gets there. */
export function moveDrawerProgress(
  progress: SharedValue<number>,
  to: number,
  spec: DrawerProgressSpec,
  onDone?: () => void
): void {
  const drawer = drawers.get(progress)
  if (drawer === undefined) {
    animateDrawerProgress(progress, to, spec, onDone)
    return
  }
  const running = drawer.layer
  // The same curve again (a second Back mid-close) keeps its timeline, as withTiming does.
  if (
    !drawer.queued &&
    running?.move.to === to &&
    'curve' in spec &&
    'curve' in running.move.spec
  ) {
    running.move = { to, spec, onDone }
    return
  }
  if (running === null && !drawer.queued) {
    drawer.drawn = progress.value
  }
  progress.value = to
  drawer.next = { to, spec, onDone }
  queue(drawer)
}

/** Holds the drawer where it shows now, with its progress there, e.g. for a finger taking it. */
export function stopDrawerProgress(progress: SharedValue<number>): void {
  const drawer = drawers.get(progress)
  if (drawer === undefined) {
    stopDrawerProgressAnimation(progress)
    return
  }
  if (drawer.layer === null && !drawer.queued) {
    return
  }
  const { travel } = drawer.geometry()
  const live = travel > 0 ? 1 - liveOffset(drawer, travel) / travel : drawer.drawn
  drawer.layer?.sheet.pause()
  drawer.layer?.backdrop.pause()
  drawer.next = null
  progress.value = live
  queue(drawer)
}

/** Callback refs for the anchor around the sheet and the backdrop, which the page moves itself. */
export function useDrawerPageLayers(args: {
  progress: SharedValue<number>
  fade: SharedValue<number>
  sheetHeight: SharedValue<number>
  lift: SharedValue<number>
  screenHeight: number
}): { sheetRef: (node: unknown) => void; backdropRef: (node: unknown) => void } {
  const { progress, fade, sheetHeight, lift } = args
  const screenHeight = useRef(args.screenHeight)
  useLayoutEffect(() => {
    screenHeight.current = args.screenHeight
    refitLayer(drawers.get(progress))
  }, [args.screenHeight, progress])
  useAnimatedReaction(
    () => sheetHeight.value,
    () => refitLayer(drawers.get(progress)),
    [progress, sheetHeight]
  )
  const nodes = useRef<{ sheet: HTMLElement | null; backdrop: HTMLElement | null }>({
    sheet: null,
    backdrop: null
  })
  const sheetRef = useCallback((node: unknown) => {
    nodes.current.sheet = node instanceof HTMLElement ? node : null
  }, [])
  const backdropRef = useCallback((node: unknown) => {
    nodes.current.backdrop = node instanceof HTMLElement ? node : null
  }, [])
  // A layout effect, so the drawer is registered before its first open runs.
  useLayoutEffect(() => {
    const { sheet, backdrop } = nodes.current
    if (sheet === null || backdrop === null || typeof sheet.animate !== 'function') {
      return
    }
    // The first open's offsets and dim curve need the real height, which onLayout reports late.
    const measured = sheet.lastElementChild instanceof HTMLElement ? sheet.lastElementChild : null
    if (measured !== null && measured.offsetHeight > 0) {
      sheetHeight.value = measured.offsetHeight
    }
    const drawer: Drawer = {
      progress,
      fade,
      sheet,
      backdrop,
      geometry: () => ({
        travel: bottomDrawerTravel(sheetHeight.value, screenHeight.current),
        sheetHeight: sheetHeight.value
      }),
      lift,
      drawn: progress.value,
      layer: null,
      next: null,
      queued: false,
      disposed: false
    }
    drawers.set(progress, drawer)
    return () => {
      drawer.disposed = true
      cancelLayer(drawer)
      if (drawers.get(progress) === drawer) {
        drawers.delete(progress)
      }
    }
  }, [progress, fade, sheetHeight, lift])
  return { sheetRef, backdropRef }
}
