import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, StyleSheet, View } from 'react-native'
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
const EASING = Easing.bezier(...SHEET_CURVE)
// A fold moves only about a screenful of rows under its header: the rest drop or arrive at full height,
// so a shrinking or zero-height run never lets the list mount more of a long section.
const FOLD_ANIMATED_ROWS = 16

function foldMs(reduced: boolean): number {
  return reduced ? REDUCED_MOTION_DISMISS_FADE_MS : CONTENT_RESIZE_MS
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
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [])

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
        const timer = setTimeout(() => {
          timers.current.delete(timer)
          setFolds((current) => {
            if (current.get(collapseKey) !== fold) {
              return current
            }
            const next = new Map(current)
            next.delete(collapseKey)
            return next
          })
        }, foldMs(reduced))
        timers.current.add(timer)
      }
      toggleCollapsed(collapseKey)
    },
    [toggleCollapsed, reduced]
  )

  const shownSections = useMemo(
    () =>
      folds.size === 0
        ? sections
        : sections.map((section) => {
            const fold = folds.get(sectionFoldKey(section))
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
  const [progress] = useState(() => new Animated.Value(phase === 'unfolding' ? 0 : 1))
  const [natural, setNatural] = useState(0)
  // Unframed, the row is a plain box; it takes a clipped height only while it moves.
  const [framed, setFramed] = useState(phase === 'unfolding')
  if (phase === 'folding' && !framed) {
    setFramed(true)
  }
  // Keyed on where it heads, so an unfold that turns "shown" when the list lets go keeps its run.
  const target = phase === 'folding' ? 0 : 1
  useEffect(() => {
    if (!framed) {
      return
    }
    const animation = Animated.timing(progress, {
      toValue: target,
      duration: foldMs(reduced),
      easing: EASING,
      useNativeDriver: false
    })
    animation.start(({ finished }) => {
      if (finished && target === 1) {
        setFramed(false)
      }
    })
    return () => animation.stop()
  }, [target, framed, reduced, progress])
  const frameStyle = framed
    ? [
        styles.clip,
        { opacity: progress },
        reduced
          ? null
          : { height: progress.interpolate({ inputRange: [0, 1], outputRange: [0, natural] }) }
      ]
    : null
  const folding = phase === 'folding'
  return (
    <Animated.View
      style={frameStyle}
      pointerEvents={folding ? 'none' : 'auto'}
      accessibilityElementsHidden={folding}
      importantForAccessibility={folding ? 'no-hide-descendants' : 'auto'}
      aria-hidden={folding}
    >
      <View
        // Out of flow while the height animates: inside the clipped, zero-height frame it would measure zero.
        style={framed && !reduced ? styles.measured : undefined}
        onLayout={(event) => {
          const height = event.nativeEvent.layout.height
          if (height !== natural) {
            setNatural(height)
          }
        }}
      >
        {children}
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  measured: { position: 'absolute', top: 0, left: 0, right: 0 }
})
