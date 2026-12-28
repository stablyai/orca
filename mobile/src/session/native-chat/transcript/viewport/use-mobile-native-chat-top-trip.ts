import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import { glideScroll } from '../../../../components/motion/scroll-ease.web'
import { registerStatusBarTapScroller } from '../../../../platform/status-bar/status-bar-tap-scrollers'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import {
  mobileNativeChatReadingDrift,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import type { MobileNativeChatScrollEventTarget } from './mobile-native-chat-scroll-gesture'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { DRAW_BATCH, drawnStateFor } from './mobile-native-chat-windowing'
import {
  savedMobileNativeChatPlace,
  type MobileNativeChatDrawn,
  type MobileNativeChatSavedPlace
} from './use-mobile-native-chat-place-keeper'

type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget
/** Times one tap goes on up as older messages land; past that a very long chat loads as the reader scrolls. */
const MAX_CLIMBS = 8
const READER_INPUT = ['touchstart', 'wheel', 'pointerdown'] as const

type Deps = {
  scroller: () => Scroller | null
  latest: RefObject<{
    keys: readonly string[]
    first: number
    n: number
    drawn: MobileNativeChatDrawn
    rowKeys: MobileNativeChatRowKeys
  }>
  roots?: MobileNativeChatScrollRoots
  isFollowing: () => boolean
  write: (s: Scroller, to: number) => void
  setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
  sendPin: { layout: (s: Scroller) => boolean; interrupt: () => unknown }
  notePlace: (s: Scroller) => void
  keepPlace: (s: Scroller, force?: boolean) => boolean
  forgetPlace: () => void
  /** Rows held for a moving finger are let go: the reader is leaving them. */
  unhold: () => void
  redraw: () => void
  onLeaveTail: () => void
  onReturnToTail: () => void
}

type Trip = {
  scope: string
  /** Null when the reader was following the end of the chat. */
  back: MobileNativeChatSavedPlace | null
  heading: 'top' | 'back'
  /** `drawing` waits for the commit that draws `drawn`, the rows it is going to. */
  phase: 'drawing' | 'gliding' | 'resting'
  drawn: MobileNativeChatDrawn | null
  /** The reader touched the list before it set off: it stops as soon as it has. */
  halted: boolean
  /** Stays at the top while older messages load above it, until the reader touches the list. */
  holdsTop: boolean
  climbs: number
  /** How far the reader has scrolled from where the trip left them; within a screen, the way back stays open. */
  strayed: number
}

export type MobileNativeChatTopTrip = {
  /** Each layout before paint; true while the trip owns the scroll, so the place keeper stands aside. */
  layout: (s: Scroller) => boolean
  /** Settles the scroll after a layout; true when the chat opened at its tail. */
  placeAfterLayout: (s: Scroller, force?: boolean) => boolean
  /** For a jump elsewhere: neither the old place nor the way back to it is wanted. */
  forgetPlace: () => void
  /** The rows it is going to are not drawn yet; choosing others now would lose them. */
  drawing: () => boolean
  readerScrolled: (by: number) => void
  /** Something else took the reader elsewhere: there is no way back to offer. */
  cancel: () => void
}

const newTrip = (scope: string, back: Trip['back']): Trip => ({
  scope,
  back,
  heading: 'top',
  phase: 'drawing',
  drawn: null,
  halted: false,
  holdsTop: true,
  climbs: 0,
  strayed: 0
})

const topOf = (s: Scroller): number => s.clientHeight - s.scrollHeight

function createTopTrip(deps: () => Deps) {
  let trip: Trip | null = null
  let stopGlide: (() => void) | null = null
  /** Puts a glide back on its way after a layout moved the rows under it. */
  let replace = (): void => {}

  const stop = (): void => {
    stopGlide?.()
    stopGlide = null
  }
  const cancel = (): void => {
    stop()
    trip = null
  }
  const drift = (s: Scroller, back: MobileNativeChatSavedPlace): number | undefined =>
    mobileNativeChatReadingDrift(back.place, s, deps().latest.current.rowKeys, deps().roots)

  const draw = (going: Trip, drawn: MobileNativeChatDrawn): void => {
    Object.assign(going, { phase: 'drawing', drawn, halted: false })
    deps().setDrawn(drawn)
    deps().redraw()
  }
  const drawTop = (going: Trip): void => {
    const { rowKeys, keys, n } = deps().latest.current
    draw(going, drawnStateFor(rowKeys.scope, keys, 0, Math.min(n, DRAW_BATCH)))
  }
  /** Older messages landed above the top it went to: go on up to them. */
  const climb = (going: Trip): boolean => {
    if (!going.holdsTop || deps().latest.current.first === 0) {
      return false
    }
    going.climbs += 1
    going.holdsTop = going.climbs <= MAX_CLIMBS
    if (going.holdsTop) {
      drawTop(going)
    }
    return going.holdsTop
  }

  /** The place left is no longer in the chat, as after a rewind. */
  const loseWayBack = (): void => {
    cancel()
    deps().onReturnToTail()
  }

  const land = (s: Scroller, going: Trip): void => {
    stopGlide = null
    if (going.heading === 'back' && going.back && drift(s, going.back) === undefined) {
      loseWayBack()
      return
    }
    going.phase = 'resting'
    deps().notePlace(s)
    if (going.heading === 'back') {
      trip = null
    } else {
      climb(going)
    }
  }
  const glide = (s: Scroller, going: Trip, distance: number, to: (left: number) => void): void => {
    going.phase = 'gliding'
    const cancelGlide = glideScroll({
      distance,
      viewHeight: s.clientHeight,
      place: (left) => {
        replace = () => to(left)
        to(left)
      },
      done: () => land(s, going)
    })
    stopGlide = going.phase === 'gliding' ? cancelGlide : null
  }
  const halt = (s: Scroller, going: Trip): void => {
    stop()
    going.phase = 'resting'
    deps().notePlace(s)
  }
  /** The rows it is going to are drawn: start moving. */
  const depart = (s: Scroller, going: Trip): void => {
    const { write } = deps()
    if (going.heading === 'top') {
      glide(s, going, topOf(s) - s.scrollTop, (left) => write(s, topOf(s) - left))
      return
    }
    const { back } = going
    const away = back ? drift(s, back) : undefined
    if (!back || away === undefined) {
      loseWayBack()
      return
    }
    // Always down from the top: the rows drawn meanwhile say nothing about the way back's length.
    const below = Math.max(0, s.scrollTop + away - topOf(s))
    glide(s, going, below, (left) => {
      const off = drift(s, back)
      if (off !== undefined) {
        write(s, s.scrollTop + off - left)
      }
    })
  }

  const goUp = (going: Trip): void => {
    Object.assign(going, { heading: 'top', holdsTop: true, climbs: 0, strayed: 0 })
    deps().onLeaveTail()
    deps().unhold()
    drawTop(going)
  }
  const goBack = (going: Trip): void => {
    if (!going.back) {
      cancel()
      deps().onReturnToTail()
      return
    }
    Object.assign(going, { heading: 'back', holdsTop: false, strayed: 0 })
    deps().unhold()
    const { place: _place, ...drawn } = going.back
    draw(going, { scope: going.scope, ...drawn })
  }

  const tapped = (): void => {
    const { scroller, latest, isFollowing, notePlace, sendPin } = deps()
    const s = scroller()
    const { first, n, rowKeys } = latest.current
    if (!s || n === 0 || (first === 0 && s.scrollHeight <= s.clientHeight + 1)) {
      return
    }
    stop()
    // Like a touch, the tap takes over from a sent message's scroll or a jump to the latest.
    sendPin.interrupt()
    if (trip?.scope !== rowKeys.scope) {
      trip = null
    }
    if (trip && Math.abs(trip.strayed) <= s.clientHeight) {
      // A tap on the way back turns round.
      ;(trip.heading === 'top' ? goBack : goUp)(trip)
      return
    }
    notePlace(s)
    const back = isFollowing() ? null : (savedMobileNativeChatPlace(rowKeys.scope) ?? null)
    trip = newTrip(rowKeys.scope, back)
    goUp(trip)
  }

  const layout = (s: Scroller): boolean => {
    const { latest, write, notePlace } = deps()
    if (!trip || trip.scope !== latest.current.rowKeys.scope) {
      cancel()
      return false
    }
    if (trip.phase === 'drawing') {
      if (latest.current.drawn === trip.drawn) {
        const going = trip
        depart(s, going)
        if (going.halted && trip === going) {
          halt(s, going)
        }
      }
      return true
    }
    if (trip.phase === 'gliding') {
      replace()
      return true
    }
    if (climb(trip)) {
      return true
    }
    if (trip.holdsTop) {
      write(s, topOf(s))
      notePlace(s)
    }
    return trip.holdsTop
  }

  return {
    tapped,
    layout,
    placeAfterLayout: (s: Scroller, force = false): boolean => {
      // A send pin easing its row owns the scroll until it lands.
      if (deps().sendPin.layout(s)) {
        cancel()
        return false
      }
      return !layout(s) && deps().keepPlace(s, force)
    },
    forgetPlace: () => {
      cancel()
      deps().forgetPlace()
    },
    cancel,
    drawing: () => trip?.phase === 'drawing',
    readerScrolled: (by: number) => {
      const s = deps().scroller()
      if (!s || trip?.phase !== 'resting') {
        return
      }
      // What shrinks above the top, like the loading spinner, clamps the scroll without the reader.
      if (trip.holdsTop && s.scrollTop - topOf(s) <= 1) {
        return
      }
      trip.holdsTop = false
      trip.strayed += by
    },
    /** A finger on the list stops it where it is, as it stops any scroll. */
    touched: () => {
      const s = deps().scroller()
      if (!trip || !s) {
        return
      }
      trip.holdsTop = false
      trip.halted = trip.phase === 'drawing'
      if (trip.phase === 'gliding') {
        halt(s, trip)
      }
    }
  }
}

/** A tap on the iOS status bar goes to the chat's oldest message, and the next one back to the reader's place. */
export function useMobileNativeChatTopTrip(args: Deps): MobileNativeChatTopTrip {
  const deps = useRef(args)
  useLayoutEffect(() => {
    deps.current = args
  })
  const [trip] = useState(() => createTopTrip(() => deps.current))
  const { scroller } = args
  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    registerStatusBarTapScroller(s, { tapped: trip.tapped })
    READER_INPUT.forEach((type) => s.addEventListener(type, trip.touched, { passive: true }))
    return () => {
      READER_INPUT.forEach((type) => s.removeEventListener(type, trip.touched))
      trip.cancel()
    }
  }, [scroller, trip])
  return trip
}
