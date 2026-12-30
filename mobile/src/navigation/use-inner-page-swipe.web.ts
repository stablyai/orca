import { useContext, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { withSpring } from 'react-native-reanimated'
import { usePageBridgeClientIfPresent } from '../transport/connection/client-context.web'
import type { BridgeBackSwipe } from '../mobile-web-shell/bridge/native-capabilities/bridge-back-swipe'
import { swipeSettle } from './push-motion'
import { BackClaimScopeContext } from './route-shown'
import type { InnerPage } from './use-inner-page-swipe'

// Back closes the page within a render; one that asked something or did nothing instead sends it home.
const BACK_WAIT_MS = 100
// A landscape phone's side inset at most: a box further in (a pane, an iPad sheet) isn't at the finger's edge.
const SIDE_INSET_MAX_PX = 64

const openBoxes = new Set<HTMLElement>()

type Drag = { readonly width: number; readonly origin: number; progress: number }

/**
 * An open inner page follows the shell's iOS edge swipe, as the stack's screens do, when it is the
 * innermost one in front and Back would not pop the stack. Under a sheet, or on its way out, it
 * leaves the swipe a plain Back on release.
 */
export function useInnerPageSwipe(page: InnerPage, open: boolean): void {
  const client = usePageBridgeClientIfPresent()
  const scope = useContext(BackClaimScopeContext)
  const latest = useRef(page)
  useLayoutEffect(() => {
    latest.current = page
  })

  // Layout, not passive: a step between a page closing and its cleanup would stop its slide.
  useLayoutEffect(() => {
    const box: unknown = latest.current.box.current
    if (client === null || !open || !(box instanceof HTMLElement)) {
      return
    }
    const { slide, swipe } = latest.current
    let drag: Drag | null = null
    let declined = false
    let held = false
    let backWait: ReturnType<typeof setTimeout> | undefined
    const hold = (next: boolean) => {
      if (next !== held) {
        held = next
        latest.current.onHold(next)
      }
    }
    const settleHome = (speed: number) => {
      slide.value = withSpring(0, swipeSettle(Math.min(speed, 0)), (finished) => {
        if (finished) {
          hold(false)
        }
      })
    }
    const start = (dx: number): Drag | null => {
      if (swipe.current.closing || client.backSwipePopsStack(scope) || !isInFront(box)) {
        return null
      }
      const width = Math.max(box.clientWidth, 1)
      // Caught on its way in or home: carry on from where the page is, not where the finger is.
      const live = slide.value * width
      // Now, so the first step already moves the page off what lies under it.
      flushSync(() => hold(true))
      return { width, origin: live > 0 ? live - dx : 0, progress: slide.value }
    }
    const place = (moving: Drag, dx: number) => {
      moving.progress = Math.min(Math.max((dx + moving.origin) / moving.width, 0), 1)
      slide.value = moving.progress
    }
    const follow = (step: BridgeBackSwipe) => {
      if (step.phase === 'move') {
        if (drag === null && !declined) {
          drag = start(step.dx)
          declined = drag === null
        }
        // Closed by something else under the finger.
        if (swipe.current.closing) {
          drag = null
          declined = true
        }
        if (drag !== null) {
          place(drag, step.dx)
        }
        return
      }
      declined = false
      const moving = drag
      drag = null
      if (moving === null || swipe.current.closing) {
        return
      }
      place(moving, step.dx)
      const speed = step.vx / moving.width
      if (!step.commit) {
        settleHome(speed)
        return
      }
      // The client goes Back right after this returns; the close that follows takes the speed.
      swipe.current.speed = Math.max(speed, 0)
      clearTimeout(backWait)
      backWait = setTimeout(() => {
        if (swipe.current.speed !== null) {
          swipe.current.speed = null
          settleHome(0)
        }
      }, BACK_WAIT_MS)
    }
    // The shell's swipe takes its touch from the page, so a new one means that swipe's end was lost.
    const touched = () => {
      if (drag !== null) {
        drag = null
        settleHome(0)
      }
    }
    // A page suspended mid-swipe may never hear its end.
    const hidden = () => {
      if (document.visibilityState === 'hidden' && drag !== null) {
        drag = null
        slide.value = 0
        hold(false)
      }
    }
    openBoxes.add(box)
    const stop = client.followBackSwipe(follow)
    const listen = { capture: true, passive: true }
    document.addEventListener('touchstart', touched, listen)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      openBoxes.delete(box)
      stop()
      document.removeEventListener('touchstart', touched, listen)
      document.removeEventListener('visibilitychange', hidden)
      clearTimeout(backWait)
      swipe.current.speed = null
      hold(false)
    }
  }, [client, open, scope])
}

/** Whether a person sees this box, and no page open deeper inside it, where the finger came in. */
function isInFront(box: HTMLElement): boolean {
  const { left, right, top, bottom } = box.getBoundingClientRect()
  if (left > SIDE_INSET_MAX_PX) {
    return false
  }
  const x = (Math.max(left, 0) + Math.min(right, window.innerWidth)) / 2
  const y = (Math.max(top, 0) + Math.min(bottom, window.innerHeight)) / 2
  // Whatever covers it, a sheet, a menu or a viewer, is what this finds instead.
  if (!box.contains(document.elementFromPoint(x, y))) {
    return false
  }
  for (const other of openBoxes) {
    if (other !== box && box.contains(other) && isInFront(other)) {
      return false
    }
  }
  return true
}
