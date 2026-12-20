import { useCallback, useEffect, useMemo, useState } from 'react'
import { CONTENT_RESIZE_MS } from '../../components/motion/sheet-motion-values'
import type { FoldPhase } from '../../host-screen/workspace-list/host-list-fold'
import { useSharedNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type { Section, Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { SimpleMoreRow } from './SimpleSectionHeading'
import { splitInactiveWorkspaces } from './simple-workspace-fold'

/** Folds each section's untouched workspaces under a "N more" row; a search lists everything. */
export function useInactiveFolds(sections: readonly Section[], enabled: boolean) {
  const t = useMobileTranslation()
  // Folding only needs the minute; each row ticks its own age.
  const now = useSharedNow(60_000)
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set())
  // A section just opened: its older rows ease in at the end of the project.
  const [opening, setOpening] = useState<string | null>(null)
  const toggle = useCallback(
    (key: string) => {
      const next = new Set(unfolded)
      const opens = !next.delete(key)
      if (opens) {
        next.add(key)
      }
      setUnfolded(next)
      setOpening(opens ? key : null)
    },
    [unfolded]
  )
  useEffect(() => {
    if (opening === null) {
      return
    }
    const timer = setTimeout(() => setOpening(null), CONTENT_RESIZE_MS)
    return () => clearTimeout(timer)
  }, [opening])
  const { folded, counts, shownCounts } = useMemo((): {
    folded: Section[]
    counts: Map<string, number>
    shownCounts: Map<string, number>
  } => {
    const counts = new Map<string, number>()
    const shownCounts = new Map<string, number>()
    if (!enabled) {
      return { folded: [...sections], counts, shownCounts }
    }
    const folded = sections.map((section) => {
      const { shown, folded: hidden } = splitInactiveWorkspaces(section.data, now)
      if (hidden.length === 0) {
        return section
      }
      counts.set(section.key, hidden.length)
      shownCounts.set(section.key, shown.length)
      // Opened rows go after the rest, where the eye already is, not back in their sorted places.
      return { ...section, data: unfolded.has(section.key) ? [...shown, ...hidden] : shown }
    })
    return { folded, counts, shownCounts }
  }, [enabled, sections, now, unfolded])
  const renderFooter = useCallback(
    (section: Section) => {
      const count = counts.get(section.key)
      if (!count) {
        return null
      }
      const open = unfolded.has(section.key)
      const label = open
        ? t('homeWorkspaces.simple.showFewer', 'Show fewer')
        : t('homeWorkspaces.simple.more', '{{count}} more', { count })
      return <SimpleMoreRow label={label} open={open} onPress={() => toggle(section.key)} />
    },
    [counts, unfolded, t, toggle]
  )
  const phaseOf = useCallback(
    (section: Section, index: number): FoldPhase =>
      opening === section.key && index >= (shownCounts.get(section.key) ?? Infinity)
        ? 'unfolding'
        : 'shown',
    [opening, shownCounts]
  )
  return { sections: folded, renderFooter, phaseOf }
}

/** Children that need the user, by their parent: what a collapsed children line calls out. */
export function useChildrenNeedingYou(
  rows: readonly Worktree[],
  parentKeyOf: (child: Worktree) => string | null
): ReadonlyMap<string, number> {
  return useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of rows) {
      const key = row.parentWorktreeId ? parentKeyOf(row) : null
      if (key && hasWorktreeAgentState(row) && getWorktreeDotStatus(row) === 'permission') {
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    return counts
  }, [rows, parentKeyOf])
}

type PhaseOf = (section: Section, index: number) => FoldPhase

/** A row's motion: the first fold that moves it, else the second. */
export function useCombinedFoldPhase(first: PhaseOf, second: PhaseOf): PhaseOf {
  return useCallback(
    (section: Section, index: number) => {
      const phase = first(section, index)
      return phase === 'shown' ? second(section, index) : phase
    },
    [first, second]
  )
}
