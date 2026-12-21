import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CONTENT_RESIZE_MS,
  REDUCED_MOTION_DISMISS_FADE_MS
} from '../../components/motion/sheet-motion-values'
import type { FoldPhase } from '../../host-screen/workspace-list/host-list-fold'
import type { Section, WorkspaceListItem } from '../../worktree/workspace-list/workspace-list-types'

// An unfold waits for the children to arrive (the open state may round-trip) before its clock starts.
type LineageFold =
  | { phase: 'unfolding'; arrived: boolean }
  | { phase: 'folding'; held: readonly WorkspaceListItem[] }

const NO_FOLDS: ReadonlyMap<string, LineageFold> = new Map()
// Like a section fold, only about a screenful of children moves; the rest arrive or drop at once.
const ANIMATED_CHILDREN = 16
// Children that never arrive stop waiting after this.
const ARRIVAL_WAIT_MS = 2000

const depthOf = (item: WorkspaceListItem | undefined) => item?.view.lineageDepth ?? 0

function descendantsOf(
  sections: readonly Section[],
  parentKey: string,
  keyOf: (item: WorkspaceListItem) => string
): WorkspaceListItem[] {
  for (const section of sections) {
    const index = section.data.findIndex((item) => keyOf(item) === parentKey)
    if (index === -1) {
      continue
    }
    const depth = depthOf(section.data[index])
    const children: WorkspaceListItem[] = []
    for (let next = index + 1; next < section.data.length; next += 1) {
      const item = section.data[next]!
      if (depthOf(item) <= depth) {
        break
      }
      children.push(item)
    }
    return children
  }
  return []
}

/**
 * A parent's children line opens and closes its children with the section fold's motion: closing
 * holds the rows while they ease shut, opening eases each new row open.
 */
export function useLineageFolds(props: {
  sections: Section[]
  onToggle: (item: WorkspaceListItem) => void
  keyOf: (item: WorkspaceListItem) => string
  reduced: boolean
}) {
  const { onToggle, keyOf, reduced } = props
  const [folds, setFolds] = useState(NO_FOLDS)
  const sectionsRef = useRef(props.sections)
  useEffect(() => {
    sectionsRef.current = props.sections
  }, [props.sections])
  const foldMs = reduced ? REDUCED_MOTION_DISMISS_FADE_MS : CONTENT_RESIZE_MS

  const toggle = useCallback(
    (item: WorkspaceListItem) => {
      const key = keyOf(item)
      const held = item.view.lineageCollapsed
        ? []
        : descendantsOf(sectionsRef.current, key, keyOf).slice(0, ANIMATED_CHILDREN)
      const fold: LineageFold | null = item.view.lineageCollapsed
        ? { phase: 'unfolding', arrived: false }
        : held.length > 0
          ? { phase: 'folding', held }
          : null
      if (fold) {
        setFolds((current) => new Map(current).set(key, fold))
      }
      onToggle(item)
    },
    [keyOf, onToggle]
  )

  // Once an unfolding parent's children are in the list, their fold's own clock starts.
  useEffect(() => {
    const arrived = [...folds].filter(
      ([key, fold]) =>
        fold.phase === 'unfolding' &&
        !fold.arrived &&
        descendantsOf(props.sections, key, keyOf).length > 0
    )
    if (arrived.length > 0) {
      setFolds((current) => {
        const next = new Map(current)
        for (const [key] of arrived) {
          next.set(key, { phase: 'unfolding', arrived: true })
        }
        return next
      })
    }
  }, [folds, props.sections, keyOf])

  // Each fold lets go after its motion; an unfold whose children never arrive stops waiting.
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
        fold.phase === 'unfolding' && !fold.arrived ? ARRIVAL_WAIT_MS : foldMs
      )
    )
    return () => timers.forEach(clearTimeout)
  }, [folds, foldMs])

  const sections = useMemo(() => {
    if (folds.size === 0) {
      return props.sections
    }
    return props.sections.map((section) => {
      let data = section.data
      for (const [parentKey, fold] of folds) {
        if (fold.phase !== 'folding') {
          continue
        }
        const index = data.findIndex((item) => keyOf(item) === parentKey)
        // Held only once the list has dropped them; until then they are still in place.
        if (index === -1 || depthOf(data[index + 1]) > depthOf(data[index])) {
          continue
        }
        data = [...data.slice(0, index + 1), ...fold.held, ...data.slice(index + 1)]
      }
      return data === section.data ? section : { ...section, data }
    })
  }, [props.sections, folds, keyOf])

  const phaseOf = useCallback(
    (section: Section, index: number): FoldPhase => {
      if (folds.size === 0) {
        return 'shown'
      }
      let depth = depthOf(section.data[index])
      for (let previous = index - 1; previous >= 0 && depth > 0; previous -= 1) {
        const ancestor = section.data[previous]!
        if (depthOf(ancestor) < depth) {
          const fold = folds.get(keyOf(ancestor))
          if (fold) {
            return fold.phase
          }
          depth = depthOf(ancestor)
        }
      }
      return 'shown'
    },
    [folds, keyOf]
  )

  return { sections, toggle, phaseOf }
}
