import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { usePageBridgeClientIfPresent } from '../transport/connection/client-context.web'
import { readReduceMotion } from '../platform/accessibility/use-reduced-motion.web'
import {
  BRIDGE_BACK_SWIPE_PROGRESS_GRANT,
  type BridgeBackSwipe
} from '../mobile-web-shell/bridge/native-capabilities/bridge-back-swipe'
import {
  endStackDrag,
  placeStackDrag,
  settleStackDrag,
  startStackDrag,
  type StackDrag,
  type StackDragScreens
} from './host-stack-motion.web'

// A committed release the stack hasn't popped for by then (Back went elsewhere) settles back instead.
const POP_WAIT_MS = 300
// Let go this close to the edge, the screens just drop back: no settle, so no half-second tap shield.
const SETTLE_MIN_PROGRESS = 0.02
// The shell's edge strip, where a touch may become its swipe; matches MobileWebShellBackEdgeSwipe.
const EDGE_STRIP_PX = 20
// A cancelled touch may be the swipe taking over, its first step still on the way.
const CANCEL_WAIT_MS = 200

/** A committed swipe, for the pop it causes to carry on from where the finger let go. */
export type StackRelease = { readonly drag: StackDrag; readonly screens: StackDragScreens }

type PendingRelease = StackRelease & { readonly key: string; readonly underKey: string }

type Drag = {
  readonly topKey: string
  readonly underKey: string
  readonly screens: StackDragScreens
  readonly width: number
  // Where the finger's first step put the screen, for a drag that caught a settle mid-way.
  origin: number
  moved: boolean
  progress: number
}

/**
 * The top screen follows the shell's iOS edge swipe, only while Back would just pop this idle stack;
 * otherwise (a sheet, a leave guard, Reduce Motion) the swipe stays a plain Back on release.
 * `onFollowUnder` names the screen beneath once the finger moves, so it renders as shown.
 */
export function useHostStackBackSwipe(args: {
  nodes: Map<string, HTMLElement>
  topKey: string | undefined
  underKey: string | undefined
  idle: boolean
  onFollowUnder: (key: string | null) => void
}): { readonly take: (leavingKey: string) => StackRelease | undefined } {
  const client = usePageBridgeClientIfPresent()
  const latest = useRef(args)
  useLayoutEffect(() => {
    latest.current = args
  })
  const drag = useRef<Drag | null>(null)
  const declined = useRef(false)
  const release = useRef<PendingRelease | null>(null)
  const settling = useRef<{ finish: (handOnUnder?: boolean) => void; underKey: string } | null>(
    null
  )

  useEffect(() => {
    if (client === null) {
      return
    }
    const { later, clearAll } = ownedTimers()
    const drop = (held: Drag) => {
      endStackDrag(held.screens)
      latest.current.onFollowUnder(null)
    }
    const settleBack = (held: Drag, at: StackDrag) => {
      if (at.progress < SETTLE_MIN_PROGRESS) {
        drop(held)
        return
      }
      // Done however it ends: settled, or cut short by a swipe or a slide.
      const entry = {
        underKey: held.underKey,
        finish: settleStackDrag(held.screens, at, () => {
          if (settling.current === entry) {
            settling.current = null
            latest.current.onFollowUnder(null)
          }
        })
      }
      settling.current = entry
    }
    const progressOf = (held: Drag, dx: number) =>
      Math.min(Math.max((dx + held.origin) / held.width, 0), 1)
    const canFollow = (topKey: string) =>
      latest.current.idle &&
      latest.current.topKey === topKey &&
      release.current === null &&
      !readReduceMotion() &&
      client.backSwipePopsStack()
    const start = (dx = 0): Drag | null => {
      const { nodes, topKey, underKey } = latest.current
      const moving = topKey === undefined ? undefined : nodes.get(topKey)
      const under = underKey === undefined ? undefined : nodes.get(underKey)
      if (!moving || !under || !topKey || !underKey || !canFollow(topKey)) {
        return null
      }
      // Caught mid-settle: carry on from where the screen is, not where the finger is.
      const live =
        settling.current === null ? dx : new DOMMatrix(getComputedStyle(moving).transform).m41
      settling.current?.finish(false)
      const screens = startStackDrag(moving, under)
      const width = Math.max(moving.clientWidth, 1)
      return { topKey, underKey, screens, width, origin: live - dx, moved: false, progress: 0 }
    }
    // Ready the screen beneath as the finger lands on the edge, so its first draw isn't a hitch in the drag.
    const ready = (event: TouchEvent) => {
      // The shell's swipe takes its touch from the page, so a new one means that swipe's end was lost.
      const stale = drag.current
      if (stale?.moved) {
        drag.current = null
        settleBack(stale, { progress: stale.progress, velocity: 0, width: stale.width })
      }
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      const shell = client.getShellSession()
      if (
        touch !== undefined &&
        touch.clientX <= EDGE_STRIP_PX &&
        drag.current === null &&
        settling.current === null &&
        shell?.grants.native.includes(BRIDGE_BACK_SWIPE_PROGRESS_GRANT) === true
      ) {
        drag.current = start()
      }
    }
    const unready = () => {
      const held = drag.current
      if (held !== null && !held.moved) {
        drag.current = null
        endStackDrag(held.screens)
      }
    }
    const unreadyLater = () => {
      const held = drag.current
      later(() => drag.current === held && unready(), CANCEL_WAIT_MS)
    }
    const move = (dx: number) => {
      if (drag.current === null && !declined.current) {
        drag.current = start(dx)
        declined.current = drag.current === null
      }
      const held = drag.current
      if (held === null) {
        return
      }
      if (!held.moved) {
        // Readied at touchdown: a sheet may have opened since (a long press at the edge).
        if (!canFollow(held.topKey)) {
          unready()
          declined.current = true
          return
        }
        held.moved = true
        startTransition(() => latest.current.onFollowUnder(held.underKey))
      }
      held.progress = progressOf(held, dx)
      placeStackDrag(held.screens, held.progress)
    }
    const follow = (swipe: BridgeBackSwipe) => {
      if (swipe.phase === 'move') {
        move(swipe.dx)
        return
      }
      declined.current = false
      const held = drag.current
      drag.current = null
      if (held === null) {
        return
      }
      // Readied by a touch but never moved (this swipe was declined): nothing to settle.
      if (!held.moved) {
        endStackDrag(held.screens)
        return
      }
      const at = { progress: progressOf(held, swipe.dx), velocity: swipe.vx, width: held.width }
      if (!swipe.commit) {
        settleBack(held, at)
        return
      }
      // The client goes Back right after this returns; the pop that follows takes the release, and
      // batches with this so the screen beneath, about to be the top, is never named past it.
      latest.current.onFollowUnder(null)
      const pending = { key: held.topKey, underKey: held.underKey, drag: at, screens: held.screens }
      release.current = pending
      later(() => {
        if (release.current !== pending) {
          return
        }
        release.current = null
        if (latest.current.topKey === held.topKey) {
          settleBack(held, at)
        } else {
          drop(held)
        }
      }, POP_WAIT_MS)
    }
    // A page suspended mid-swipe may never hear its end, which would leave the tap cover up.
    const hidden = () => {
      const held = drag.current
      if (held !== null) {
        drag.current = null
        drop(held)
      }
    }
    const stop = client.followBackSwipe(follow)
    const stopPage = listenToPage({ start: ready, end: unready, cancel: unreadyLater, hidden })
    return () => {
      stop()
      stopPage()
      clearAll()
      settling.current?.finish()
      const held = drag.current ?? release.current
      if (held !== null) {
        endStackDrag(held.screens)
      }
      drag.current = null
      release.current = null
    }
  }, [client])

  // A push or pop from elsewhere takes the stack back from the finger and cuts a settle short; a pop
  // with no slide (the wide layout) leaves a release nothing takes. Runs before the stack's motion effect.
  const { topKey, idle } = args
  useLayoutEffect(() => {
    const held = drag.current
    if (held !== null && held.topKey !== topKey) {
      drag.current = null
      // The rest of this swipe must not grab the new top.
      declined.current = held.moved
      endStackDrag(held.screens)
      latest.current.onFollowUnder(null)
    }
    if (!idle) {
      settling.current?.finish(settling.current.underKey === topKey)
    }
    // Kept only for the pop slide about to take it; any other move (a push, a pop with no slide) drops it.
    const pending = release.current
    if (pending !== null && pending.key !== topKey && (idle || topKey !== pending.underKey)) {
      release.current = null
      endStackDrag(pending.screens)
    }
  }, [topKey, idle])

  return useReleaseTake(release)
}

// For the pop of `leavingKey`: where its swipe let go, if one did.
function useReleaseTake(release: RefObject<PendingRelease | null>) {
  return useMemo(
    () => ({
      take: (leavingKey: string) => {
        const pending = release.current
        if (pending === null || pending.key !== leavingKey) {
          return undefined
        }
        release.current = null
        return pending
      }
    }),
    [release]
  )
}

// Timers the effect owns, so its cleanup stops any still waiting.
function ownedTimers() {
  const timers = new Set<ReturnType<typeof setTimeout>>()
  return {
    later: (run: () => void, ms: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        run()
      }, ms)
      timers.add(timer)
    },
    clearAll: () => {
      for (const timer of timers) {
        clearTimeout(timer)
      }
    }
  }
}

function listenToPage(on: {
  start: (event: TouchEvent) => void
  end: () => void
  cancel: () => void
  hidden: () => void
}): () => void {
  const visibility = () => {
    if (document.visibilityState === 'hidden') {
      on.hidden()
    }
  }
  const listen = { capture: true, passive: true }
  document.addEventListener('touchstart', on.start, listen)
  document.addEventListener('touchend', on.end, listen)
  document.addEventListener('touchcancel', on.cancel, listen)
  document.addEventListener('visibilitychange', visibility)
  return () => {
    document.removeEventListener('touchstart', on.start, listen)
    document.removeEventListener('touchend', on.end, listen)
    document.removeEventListener('touchcancel', on.cancel, listen)
    document.removeEventListener('visibilitychange', visibility)
  }
}
