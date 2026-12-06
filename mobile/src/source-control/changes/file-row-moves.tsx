import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { View, type HostInstance } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'

const LEAVE_MS = 200
const ARRIVE_MS = 150
// Past this many rows moving at once (Stage all on a big tree) the rows just move.
const MAX_ANIMATED_MOVES = 20

type Keyed<T> = { key: string; data: readonly T[] }
type Place<T> = { key: string; sectionKey: string; index: number; item: T }
// Each diff is a batch; a batch's ghosts and arrivals end LEAVE_MS after the newest batch.
type Moves<T> = { batch: number; leaving: Place<T>[]; arriving: ReadonlySet<string> }
export type FileRowMove<T> = { item: T; key: string; leaving: boolean; arriving: boolean }

const NO_MOVES: Moves<never> = { batch: 0, leaving: [], arriving: new Set() }

function placesOf<T>(sections: readonly Keyed<T>[], keyOf: (item: T) => string) {
  const places = new Map<string, Place<T>>()
  for (const section of sections) {
    section.data.forEach((item, index) => {
      const key = keyOf(item)
      places.set(key, { key, sectionKey: section.key, index, item })
    })
  }
  return places
}

/**
 * Keeps a staged or unstaged row drawn where it was while it fades and closes its gap, and marks
 * the row that arrives in the other section, so a move never lands in one frame. Quick moves
 * add to the ones still running instead of cutting them short.
 */
export function useFileRowMoves<T, S extends Keyed<T>>(
  sections: readonly S[],
  keyOf: (item: T) => string,
  /** False while hidden: changes land without diffing, ghosts or timers. */
  animate: boolean
): (S & { data: FileRowMove<T>[] })[] {
  // Sections are rebuilt every render around the same data arrays; only new arrays are diffed.
  const initialSections: readonly Keyed<T>[] = sections
  // Null while hidden: the next visible change starts from a fresh baseline.
  const [seen, setSeen] = useState<{
    sections: readonly Keyed<T>[]
    places: ReadonlyMap<string, Place<T>> | null
  }>(() => ({ sections: initialSections, places: animate ? placesOf(sections, keyOf) : null }))
  const [moves, setMoves] = useState<Moves<T>>(NO_MOVES)
  const changed =
    sections.length !== seen.sections.length ||
    sections.some(
      (section, index) =>
        section.key !== seen.sections[index].key || section.data !== seen.sections[index].data
    )
  if (!animate) {
    // Hidden: drop any move in flight (and its timer) and only remember the arrays.
    if (changed) {
      setSeen({ sections, places: null })
    }
    if (moves !== NO_MOVES) {
      setMoves(NO_MOVES)
    }
  } else if (changed) {
    const places = placesOf(sections, keyOf)
    const before = seen.places
    setSeen({ sections, places })
    const gone = before ? [...before.values()].filter((place) => !places.has(place.key)) : []
    const added = before ? [...places.keys()].filter((key) => !before.has(key)) : []
    if (gone.length > 0 || added.length > 0) {
      // A first load or a bulk change just lands; only a few rows changing places animate.
      const animateThis =
        before !== null &&
        before.size > 0 &&
        Math.max(gone.length, added.length) <= MAX_ANIMATED_MOVES
      setMoves((previous) =>
        animateThis
          ? {
              batch: previous.batch + 1,
              // A row that came back before its ghost finished drops the ghost.
              leaving: [
                ...previous.leaving.filter((ghost) => !places.has(ghost.key)),
                ...gone
              ].slice(-MAX_ANIMATED_MOVES),
              arriving: new Set([...previous.arriving, ...added].slice(-MAX_ANIMATED_MOVES))
            }
          : NO_MOVES
      )
    }
  }
  const pending = moves.leaving.length > 0 || moves.arriving.size > 0
  useEffect(() => {
    if (!pending) {
      return undefined
    }
    // A newer batch restarts the clock; an earlier ghost has already closed by then.
    const timer = setTimeout(() => setMoves(NO_MOVES), LEAVE_MS)
    return () => clearTimeout(timer)
  }, [moves.batch, pending])
  // Rows are projected once per data or move change, not on every render of the list.
  const rowsBySection = useMemo(() => {
    const rows = new Map<string, FileRowMove<T>[]>()
    for (const section of seen.sections) {
      const data: FileRowMove<T>[] = section.data.map((item) => {
        const key = keyOf(item)
        return { item, key, leaving: false, arriving: moves.arriving.has(key) }
      })
      for (const ghost of moves.leaving) {
        if (ghost.sectionKey === section.key) {
          data.splice(Math.min(ghost.index, data.length), 0, {
            item: ghost.item,
            key: `leaving:${ghost.key}`,
            leaving: true,
            arriving: false
          })
        }
      }
      rows.set(section.key, data)
    }
    return rows
  }, [keyOf, moves, seen.sections])
  return sections.map((section) => ({ ...section, data: rowsBySection.get(section.key) ?? [] }))
}

/**
 * Every row sits in this frame, so the end of an arrival never swaps the row's element (which
 * would remount it mid-swipe). Only a row that mounts as an arrival fades in.
 */
export function MovingFileRow({ arriving, children }: { arriving: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(!arriving)
  useEffect(() => setShown(true), [])
  const motion = useMotionState(
    { opacity: shown ? 1 : 0 },
    { duration: ARRIVE_MS, curve: EASE_OUT }
  )
  return (
    <Animated.View ref={motion.ref} style={motion.style}>
      {children}
    </Animated.View>
  )
}

/** The row's last drawing, fading while its height closes so the rows under it slide up. */
export function LeavingFileRow({ children }: { children: ReactNode }) {
  const reduceMotion = useReduceMotion()
  const [gone, setGone] = useState(false)
  const [measured, setMeasured] = useState(false)
  const height = useSharedValue(0)
  const content = useRef<HostInstance>(null)
  const motion = useMotionState({ opacity: gone ? 0 : 1 }, { duration: LEAVE_MS, curve: EASE_OUT })
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const frame = useAnimatedStyle(
    () => (measured ? { height: height.value } : {}),
    [height, measured]
  )
  const collapse = (from: number) => {
    if (measured) {
      return
    }
    height.value = from
    setMeasured(true)
    // Reduce Motion: only the fade; the gap closes when the row goes.
    if (!reduceMotion) {
      height.value = withTiming(0, { duration: LEAVE_MS, easing: Easing.bezier(...EASE_OUT) })
    }
  }
  // Pages can read the row's height at once; native waits for its first layout.
  useLayoutEffect(() => {
    setGone(true)
    const node: unknown = content.current
    if (hasClientRect(node)) {
      collapse(node.getBoundingClientRect().height)
    }
    // On pages pointer-events alone lets a nested control through (react-native-web's box-none).
    if (isInertable(node)) {
      node.inert = true
    }
    // Mount only: the ghost never changes.
  }, [])
  return (
    // A drawing of a row that has already moved: no touches, and screen readers skip it.
    <Animated.View
      style={[FRAME_CLIP, frame]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <View ref={content} onLayout={(event) => collapse(event.nativeEvent.layout.height)}>
        <Animated.View ref={motion.ref} style={motion.style}>
          {children}
        </Animated.View>
      </View>
    </Animated.View>
  )
}

function hasClientRect(node: unknown): node is { getBoundingClientRect: () => DOMRect } {
  return (
    typeof node === 'object' &&
    node !== null &&
    'getBoundingClientRect' in node &&
    typeof node.getBoundingClientRect === 'function'
  )
}

function isInertable(node: unknown): node is { inert: boolean } {
  return typeof node === 'object' && node !== null && 'inert' in node
}

// Clips the closing height; a Reanimated view takes no className.
const FRAME_CLIP = { overflow: 'hidden' } as const
