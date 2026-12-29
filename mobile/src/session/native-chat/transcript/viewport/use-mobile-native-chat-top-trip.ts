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
  mobileNativeChatMarkDrift,
  mobileNativeChatReadingMark,
  type MobileNativeChatReadingMark
} from './mobile-native-chat-reading-mark'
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
  rowBox: () => unknown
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

type WayBack = { place: MobileNativeChatSavedPlace; mark: MobileNativeChatReadingMark | null }

type Trip = {
  scope: string
  /** Null when the reader was following the end of the chat. */
  back: WayBack | null
  heading: 'top' | 'back'
  /** `drawing` waits for the commit that draws `drawn`, the rows it is going to. */
  phase: 'drawing' | 'gliding' | 'resting'
  drawn: MobileNativeChatDrawn | null
  /** The reader touched the list before it set off: it stops as soon as it has. */
  halted: boolean
  /** Stays where it went while messages load or resize above, until the reader touches the list. */
  holds: boolean
  climbs: number
  touched: boolean
  /** How far the reader has scrolled from where the trip left them; past a screen, the trip is over. */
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

const SETTING_OFF = { holds: true, climbs: 0, touched: false, strayed: 0 } as const

const newTrip = (scope: string, back: Trip['back']): Trip => ({
  scope,
  back,
  heading: 'top',
  phase: 'drawing',
  drawn: null,
  halted: false,
  ...SETTING_OFF
})

const topOf = (s: Scroller): number => s.clientHeight - s.scrollHeight

function wayBackDrift(s: Scroller, { place, mark }: WayBack, deps: Deps): number | undefined {
  const { rowKeys } = deps.latest.current
  return (
    (mark ? mobileNativeChatMarkDrift(mark, s, deps.rowBox(), rowKeys) : undefined) ??
    mobileNativeChatReadingDrift(place.place, s, rowKeys, deps.roots)
  )
}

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
  const drift = (s: Scroller, back: WayBack): number | undefined => wayBackDrift(s, back, deps())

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
    if (going.heading !== 'top' || !going.holds || deps().latest.current.first === 0) {
      return false
    }
    going.climbs += 1
    going.holds = going.climbs <= MAX_CLIMBS
    if (going.holds) {
      drawTop(going)
    }
    return going.holds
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
    climb(going)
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
    Object.assign(going, SETTING_OFF, { heading: 'top' })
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
    Object.assign(going, SETTING_OFF, { heading: 'back' })
    deps().unhold()
    const { place: _place, ...drawn } = going.back.place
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
    if (trip) {
      // A tap on the way back turns round.
      ;(trip.heading === 'top' ? goBack : goUp)(trip)
      return
    }
    notePlace(s)
    const place = isFollowing() ? undefined : savedMobileNativeChatPlace(rowKeys.scope)
    const back = place ? { place, mark: mobileNativeChatReadingMark(s, deps().rowBox()) } : null
    if (back?.mark) {
      // If the marked text changes, use the row as the fallback.
      back.place = { ...back.place, place: back.place.place.filter((unit) => !unit.diagram) }
    }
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
    const off =
      trip.heading === 'top' ? topOf(s) - s.scrollTop : trip.back ? drift(s, trip.back) : undefined
    if (!trip.holds || off === undefined) {
      return false
    }
    write(s, s.scrollTop + off)
    notePlace(s)
    return true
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
    // Rows that resize, as images do, also move the scroll: only what follows a touch is the reader's.
    readerScrolled: (by: number) => {
      if (trip?.phase === 'resting' && trip.touched) {
        trip.strayed += by
        const screen = deps().scroller()?.clientHeight ?? 0
        if (Math.abs(trip.strayed) > screen) {
          cancel()
        }
      }
    },
    /** A finger on the list stops it where it is, as it stops any scroll. */
    touched: () => {
      const s = deps().scroller()
      if (!trip || !s) {
        return
      }
      if (trip.phase === 'resting' && trip.heading === 'back') {
        cancel()
        return
      }
      trip.holds = false
      trip.touched = true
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
