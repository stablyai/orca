import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import { noteRowsMoving } from '../../platform/repeat-tap'
import { cssTransition, MotionView } from '../motion/css-transition'
import {
  REDUCED_MOTION_DISMISS_FADE_MS,
  SHEET_CURVE,
  CONTENT_RESIZE_MS
} from '../motion/sheet-motion-values'

export type FoldPhase = 'shown' | 'folding' | 'unfolding'
// A folding fold keeps each section's rows by section key: one fold key can head several sections.
type Fold<Item> =
  | { phase: 'folding'; rows: ReadonlyMap<string, readonly Item[]> }
  | { phase: 'unfolding' }

// A fold moves only about a screenful of rows under its header: the rest drop as it starts or arrive
// once it ends, below the screen, so none shows at full height above rows still easing open.
export const FOLD_ANIMATED_ROWS = 16
// Rows start moving a frame after they are drawn; the list keeps them until they have settled.
const FOLD_START_SLACK_MS = 50

function foldMs(reduced: boolean): number {
  return reduced ? REDUCED_MOTION_DISMISS_FADE_MS : CONTENT_RESIZE_MS
}

/** How long a list holds a fold's rows, counted from when they are drawn. */
export function foldHoldMs(reduced: boolean): number {
  return foldMs(reduced) + FOLD_START_SLACK_MS
}

/**
 * A tapped section header folds its rows instead of dropping them: the list keeps the rows for the
 * fold's length while each eases shut with the header's chevron, and eases open on unfolding.
 * Call `begin` as the header is tapped; folds that arrive any other way just apply.
 */
export function useSectionFolds<
  Item,
  FoldSection extends { key: string; data: readonly Item[] }
>(input: {
  sections: readonly FoldSection[]
  foldKeyOf: (section: FoldSection) => string
  isClosed: (section: FoldSection) => boolean
  withData: (section: FoldSection, data: readonly Item[]) => FoldSection
  reduced: boolean
}) {
  const { sections, foldKeyOf, isClosed, withData, reduced } = input
  const [folds, setFolds] = useState<ReadonlyMap<string, Fold<Item>>>(() => new Map())
  const latest = useRef({ sections, foldKeyOf, isClosed })
  useEffect(() => {
    latest.current = { sections, foldKeyOf, isClosed }
  }, [sections, foldKeyOf, isClosed])
  // Counted from the commit, not the tap: mounting a long section can outlast the whole motion.
  // Each fold keeps its own end, so tapping another header never holds this one's rows longer.
  const endsAt = useRef(new WeakMap<Fold<Item>, number>())
  useEffect(() => {
    const now = Date.now()
    const timeLeft = (fold: Fold<Item>) => {
      const end = endsAt.current.get(fold) ?? now + foldHoldMs(reduced)
      endsAt.current.set(fold, end)
      return Math.max(0, end - now)
    }
    const timers = [...folds].map(([key, fold]) =>
      setTimeout(
        () =>
          setFolds((current) => {
            if (current.get(key) !== fold) {
              return current
            }
            const next = new Map(current)
            next.delete(key)
            return next
          }),
        timeLeft(fold)
      )
    )
    return () => timers.forEach(clearTimeout)
  }, [folds, reduced])

  const begin = useCallback((foldKey: string) => {
    const current = latest.current
    const tapped = current.sections.filter((section) => current.foldKeyOf(section) === foldKey)
    const rows = new Map(
      tapped
        .filter((section) => section.data.length > 0)
        .map((section) => [section.key, section.data.slice(0, FOLD_ANIMATED_ROWS)])
    )
    const fold: Fold<Item> | null = tapped.some(current.isClosed)
      ? { phase: 'unfolding' }
      : rows.size > 0
        ? { phase: 'folding', rows }
        : null
    if (fold) {
      setFolds((folding) => new Map(folding).set(foldKey, fold))
    }
  }, [])

  const shownSections = useMemo(
    () =>
      folds.size === 0
        ? sections
        : sections.map((section) => {
            const fold = folds.get(foldKeyOf(section))
            if (fold?.phase === 'unfolding') {
              return section.data.length > FOLD_ANIMATED_ROWS
                ? withData(section, section.data.slice(0, FOLD_ANIMATED_ROWS))
                : section
            }
            const held = fold && isClosed(section) ? fold.rows.get(section.key) : undefined
            return held ? withData(section, held) : section
          }),
    [sections, folds, foldKeyOf, isClosed, withData]
  )
  const phaseOf = useCallback(
    (section: FoldSection, index: number): FoldPhase => {
      const phase = folds.get(foldKeyOf(section))?.phase
      if (!phase || index >= FOLD_ANIMATED_ROWS) {
        return 'shown'
      }
      // Reopened from another device mid-fold: the rows ease back instead of finishing the fold.
      return phase === 'folding' && isClosed(section) ? 'folding' : 'unfolding'
    },
    [folds, foldKeyOf, isClosed]
  )
  return { sections: shownSections, begin, phaseOf }
}

const FOLD = cssTransition(['height', 'opacity'], foldMs(false), SHEET_CURVE)
const REDUCED_FOLD = cssTransition(['opacity'], foldMs(true), SHEET_CURVE)

/** A row that eases its height and opacity shut while folding, and open when it unfolds into view.
 *  Reduce Motion keeps its height and only fades. */
export function FoldRow({
  phase,
  reduced,
  gone = false,
  watched = false,
  room,
  onOpens,
  children
}: {
  phase: FoldPhase
  reduced: boolean
  /** It has left its list and is only drawn until it can fold. */
  gone?: boolean
  /** Its content changes while it stands or is shut: it folds from the height on screen and opens to
   *  the one it has by then. */
  watched?: boolean
  /** The most it may take (0 until known), so a scroll view inside still scrolls. */
  room?: number
  /** The height it is opening to, as soon as it is known. */
  onOpens?: (height: number) => void
  children: ReactNode
}) {
  const contentRef = useRef<HostInstance>(null)
  const [natural, setNatural] = useState(0)
  // Unframed ("free"), the row is a plain box; it takes a clipped height only while it moves.
  const [frame, setFrame] = useState<'free' | 'open' | 'shut'>(phase === 'shown' ? 'free' : 'shut')
  if (phase === 'folding' && frame === 'free') {
    setFrame('open')
  }
  const framed = frame !== 'free'
  // Keyed on where it heads, so an unfold that turns "shown" when the list lets go keeps its run.
  const target = phase === 'folding' ? 'shut' : 'open'
  const measured = reduced || natural > 0
  const needsMeasure = frame === 'open' && target === 'shut' && !reduced && natural === 0
  // Measure on demand only when an idle row starts folding; unfolding rows measure via onLayout.
  useLayoutEffect(() => {
    if (!needsMeasure) {
      return
    }
    let cancelled = false
    contentRef.current?.measure((_x, _y, _width, height) => {
      if (!cancelled && height > 0) {
        setNatural(height)
      }
    })
    return () => {
      cancelled = true
    }
  }, [needsMeasure])
  useEffect(() => {
    if (frame === 'free') {
      return
    }
    if (frame !== target) {
      if (!measured) {
        return
      }
      // The starting height has to be drawn once for the transition to run from it.
      const start = requestAnimationFrame(() => {
        noteRowsMoving(foldMs(reduced))
        setFrame(target)
      })
      return () => cancelAnimationFrame(start)
    }
    if (target === 'shut' && !watched) {
      return
    }
    const settle = setTimeout(() => {
      if (target === 'open') {
        setFrame('free')
      }
      if (target === 'shut' || !watched) {
        setNatural(0)
      }
    }, foldHoldMs(reduced))
    return () => clearTimeout(settle)
  }, [frame, target, measured, reduced, watched])
  const shut = frame === 'shut'
  const fits = room !== undefined
  const height = room ? Math.min(natural, room) : natural
  // Runs off the JS thread, which is busy mounting the section's rows just as they start to move.
  const frameStyle = framed
    ? [
        styles.clip,
        measured ? (reduced ? REDUCED_FOLD : FOLD) : null,
        { opacity: shut ? 0 : 1 },
        reduced || (!shut && natural === 0) ? null : { height: shut ? 0 : height }
      ]
    : null
  const inert = gone || phase === 'folding'
  return (
    <MotionView
      style={fits ? [styles.fits, frameStyle] : frameStyle}
      pointerEvents={inert ? 'none' : undefined}
      accessibilityElementsHidden={inert}
      importantForAccessibility={inert ? 'no-hide-descendants' : 'auto'}
      aria-hidden={inert}
    >
      <View
        ref={contentRef}
        collapsable={false}
        style={[
          fits && styles.fits,
          framed && room ? { maxHeight: room } : null,
          !framed || reduced
            ? undefined
            : natural === 0
              ? // Out of flow to be measured: inside the zero-height frame it would measure zero.
                shut
                ? styles.measured
                : undefined
              : // Back in flow at its own height: the frame's height can land a frame before or after
                // React's, and a row between the two then keeps its size instead of blinking shut.
                { minHeight: height }
        ]}
        onLayout={
          watched || (framed && !reduced)
            ? ({ nativeEvent: { layout } }) => {
                if (layout.height > 0 && layout.height !== natural) {
                  setNatural(layout.height)
                  if (framed && target === 'open') {
                    onOpens?.(layout.height)
                  }
                }
              }
            : undefined
        }
      >
        {children}
      </View>
    </MotionView>
  )
}

/** A section's last row ("3 more"), folding with the rows above it: a collapse drops it from the
 *  list at once, so it stays drawn until they have eased shut. */
export function FoldFooter({
  phase,
  reduced,
  children
}: {
  phase: FoldPhase
  reduced: boolean
  children: ReactNode
}) {
  const [last, setLast] = useState<ReactNode>(children)
  if (phase !== 'folding' && last !== children) {
    setLast(children)
  }
  const shown = phase === 'folding' ? last : children
  return shown ? (
    <FoldRow phase={phase} reduced={reduced}>
      {shown}
    </FoldRow>
  ) : null
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  fits: { flexShrink: 1, minHeight: 0 },
  measured: { position: 'absolute', top: 0, left: 0, right: 0 }
})
