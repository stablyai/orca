import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { cssTransition, MotionView } from '../../components/motion/css-transition'
import {
  REDUCED_MOTION_DISMISS_FADE_MS,
  SHEET_CURVE,
  CONTENT_RESIZE_MS
} from '../../components/motion/sheet-motion-values'
import type { Section, WorkspaceListItem } from '../../worktree/workspace-list/workspace-list-types'

export type FoldPhase = 'shown' | 'folding' | 'unfolding'
// A folding fold keeps each section's rows by section key: one collapse key can head a section per host.
type Fold =
  | { phase: 'folding'; rows: ReadonlyMap<string, WorkspaceListItem[]> }
  | { phase: 'unfolding' }

const NO_FOLDS: ReadonlyMap<string, Fold> = new Map()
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

export function sectionFoldKey(section: Section): string {
  return section.collapseKey ?? section.key
}

/**
 * A tapped section header folds its rows instead of dropping them: the list keeps the rows for the
 * fold's length while each eases shut with the header's chevron, and eases open on unfolding.
 * Folds that arrive from another device just apply.
 */
export function useHostListFolds({
  sections,
  collapsedGroups,
  toggleCollapsed,
  reduced
}: {
  sections: Section[]
  collapsedGroups: ReadonlySet<string>
  toggleCollapsed: (collapseKey: string) => void
  reduced: boolean
}) {
  const [folds, setFolds] = useState(NO_FOLDS)
  const sectionsRef = useRef(sections)
  const collapsedRef = useRef(collapsedGroups)
  useEffect(() => {
    sectionsRef.current = sections
    collapsedRef.current = collapsedGroups
  }, [sections, collapsedGroups])
  // Counted from the commit, not the tap: mounting a long section can outlast the whole motion.
  useEffect(() => {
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
        foldHoldMs(reduced)
      )
    )
    return () => timers.forEach(clearTimeout)
  }, [folds, reduced])

  const toggle = useCallback(
    (collapseKey: string) => {
      const rows = new Map(
        sectionsRef.current
          .filter((section) => sectionFoldKey(section) === collapseKey && section.data.length > 0)
          .map((section) => [section.key, section.data.slice(0, FOLD_ANIMATED_ROWS)])
      )
      const fold: Fold | null = collapsedRef.current.has(collapseKey)
        ? { phase: 'unfolding' }
        : rows.size > 0
          ? { phase: 'folding', rows }
          : null
      if (fold) {
        setFolds((current) => new Map(current).set(collapseKey, fold))
      }
      toggleCollapsed(collapseKey)
    },
    [toggleCollapsed]
  )

  const shownSections = useMemo(
    () =>
      folds.size === 0
        ? sections
        : sections.map((section) => {
            const fold = folds.get(sectionFoldKey(section))
            if (fold?.phase === 'unfolding') {
              return section.data.length > FOLD_ANIMATED_ROWS
                ? { ...section, data: section.data.slice(0, FOLD_ANIMATED_ROWS) }
                : section
            }
            const held =
              fold?.phase === 'folding' && collapsedGroups.has(sectionFoldKey(section))
                ? fold.rows.get(section.key)
                : undefined
            return held ? { ...section, data: held } : section
          }),
    [sections, folds, collapsedGroups]
  )
  const phaseOf = useCallback(
    (section: Section, index: number): FoldPhase => {
      const key = sectionFoldKey(section)
      const phase = folds.get(key)?.phase
      if (!phase || index >= FOLD_ANIMATED_ROWS) {
        return 'shown'
      }
      // Reopened from another device mid-fold: the rows ease back instead of finishing the fold.
      return phase === 'folding' && collapsedGroups.has(key) ? 'folding' : 'unfolding'
    },
    [folds, collapsedGroups]
  )
  return { sections: shownSections, toggle, phaseOf }
}

const FOLD = cssTransition(['height', 'opacity'], foldMs(false), SHEET_CURVE)
const REDUCED_FOLD = cssTransition(['opacity'], foldMs(true), SHEET_CURVE)

/** A row that eases its height and opacity shut while folding, and open when it unfolds into view.
 *  Reduce Motion keeps its height and only fades. */
export function FoldRow({
  phase,
  reduced,
  children
}: {
  phase: FoldPhase
  reduced: boolean
  children: ReactNode
}) {
  const [natural, setNatural] = useState(0)
  // Unframed ("free"), the row is a plain box; it takes a clipped height only while it moves.
  const [frame, setFrame] = useState<'free' | 'open' | 'shut'>(
    phase === 'unfolding' ? 'shut' : 'free'
  )
  if (phase === 'folding' && frame === 'free') {
    setFrame('open')
  }
  // Keyed on where it heads, so an unfold that turns "shown" when the list lets go keeps its run.
  const target = phase === 'folding' ? 'shut' : 'open'
  const measured = reduced || natural > 0
  useEffect(() => {
    if (frame === 'free' || (target === 'open' && !measured)) {
      return
    }
    if (frame !== target) {
      // The starting height has to be drawn once for the transition to run from it.
      const start = requestAnimationFrame(() => setFrame(target))
      return () => cancelAnimationFrame(start)
    }
    if (target === 'open') {
      const settle = setTimeout(() => setFrame('free'), foldHoldMs(reduced))
      return () => clearTimeout(settle)
    }
    return undefined
  }, [frame, target, measured, reduced])
  const framed = frame !== 'free'
  const shut = frame === 'shut'
  // Runs off the JS thread, which is busy mounting the section's rows just as they start to move.
  const frameStyle = framed
    ? [
        styles.clip,
        reduced ? REDUCED_FOLD : FOLD,
        { opacity: shut ? 0 : 1 },
        reduced ? null : { height: shut ? 0 : natural }
      ]
    : null
  const folding = phase === 'folding'
  return (
    <MotionView
      style={frameStyle}
      pointerEvents={folding ? 'none' : 'auto'}
      accessibilityElementsHidden={folding}
      importantForAccessibility={folding ? 'no-hide-descendants' : 'auto'}
      aria-hidden={folding}
    >
      <View
        style={
          !framed || reduced
            ? undefined
            : natural === 0
              ? // Out of flow to be measured: inside the zero-height frame it would measure zero.
                styles.measured
              : // Back in flow at its own height: the frame's height can land a frame before or after
                // React's, and a row between the two then keeps its size instead of blinking shut.
                { minHeight: natural }
        }
        onLayout={(event) => {
          const height = event.nativeEvent.layout.height
          if (height !== natural) {
            setNatural(height)
          }
        }}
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
  if (children && last !== children) {
    setLast(children)
  }
  const shown = children || (phase === 'folding' ? last : null)
  return shown ? (
    <FoldRow phase={phase} reduced={reduced}>
      {shown}
    </FoldRow>
  ) : null
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  measured: { position: 'absolute', top: 0, left: 0, right: 0 }
})
