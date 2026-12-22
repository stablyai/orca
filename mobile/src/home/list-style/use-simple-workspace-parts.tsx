import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAgentSpinnerActive } from '../../agents/presentation/agent-spinner-visibility'
import { CONTENT_RESIZE_MS } from '../../components/motion/sheet-motion-values'
import type { FoldPhase } from '../../host-screen/workspace-list/host-list-fold'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { getMobileWorkspaceLineageChildren } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import { SimpleMoreRow } from './SimpleSectionHeading'
import {
  inactiveFoldCutoff,
  inactiveFoldThresholds,
  splitInactiveWorkspaces
} from './simple-workspace-fold'

const EMPTY_THRESHOLDS: readonly number[] = []
const hasPendingThreshold = (cutoff: number): boolean => cutoff !== Infinity

/** Folds each section's untouched workspaces under a "N more" row; a search lists everything. */
export function useInactiveFolds(
  sections: readonly Section[],
  enabled: boolean,
  /** A row the fold must leave shown, e.g. a collapsed parent whose child needs you. */
  held?: (item: WorkspaceListItem) => boolean
) {
  const t = useMobileTranslation()
  const active = useAgentSpinnerActive()
  const thresholds = useMemo(
    () => (enabled ? inactiveFoldThresholds(sections, held) : EMPTY_THRESHOLDS),
    [enabled, sections, held]
  )
  const selectCutoff = useCallback(
    (now: number) => inactiveFoldCutoff(thresholds, now),
    [thresholds]
  )
  // Only redraw when a workspace crosses the inactivity cutoff; stop ticking once none can.
  const cutoff = useSharedNowSnapshot(
    60_000,
    selectCutoff,
    enabled && active && thresholds.length > 0,
    hasPendingThreshold
  )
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
      const { shown, folded: hidden } = splitInactiveWorkspaces(section.data, cutoff, held)
      if (hidden.length === 0) {
        return section
      }
      counts.set(section.key, hidden.length)
      shownCounts.set(section.key, shown.length)
      // Opened rows go after the rest, where the eye already is, not back in their sorted places.
      return { ...section, data: unfolded.has(section.key) ? [...shown, ...hidden] : shown }
    })
    return { folded, counts, shownCounts }
  }, [enabled, sections, cutoff, unfolded, held])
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
  return useMemo(
    () => ({ sections: folded, renderFooter, phaseOf }),
    [folded, renderFooter, phaseOf]
  )
}

/** Children that need the user, keyed by `keyOf(parent)`: what a collapsed children line calls out.
 *  Parents resolve as the list nests them, folder workspaces included. */
export function useChildrenNeedingYou(
  rows: readonly Worktree[],
  keyOf: (row: Worktree) => string
): ReadonlyMap<string, number> {
  return useMemo(() => {
    const childrenByParent = getMobileWorkspaceLineageChildren(rows)
    const counts = new Map<string, number>()
    for (const row of rows) {
      const needing = (childrenByParent.get(getWorktreeRowIdentity(row)) ?? []).filter(
        (child) => hasWorktreeAgentState(child) && getWorktreeDotStatus(child) === 'permission'
      ).length
      if (needing > 0) {
        counts.set(keyOf(row), needing)
      }
    }
    return counts
  }, [rows, keyOf])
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
