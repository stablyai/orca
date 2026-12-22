import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  FOLD_ANIMATED_ROWS,
  foldHoldMs,
  type FoldPhase
} from '../../host-screen/workspace-list/host-list-fold'
import { useSharedNow } from '../../hooks/use-now'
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
import { splitInactiveWorkspaces } from './simple-workspace-fold'

/** Folds each section's untouched workspaces under a "N more" row; a search lists everything. */
export function useInactiveFolds(
  sections: readonly Section[],
  enabled: boolean,
  /** A row the fold must leave shown, e.g. a collapsed parent whose child needs you. */
  held?: (item: WorkspaceListItem) => boolean
) {
  const t = useMobileTranslation()
  // Folding only needs the minute; each row ticks its own age.
  const now = useSharedNow(60_000)
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set())
  // The section just tapped: its older rows ease open, or shut, at the end of the project.
  const [moving, setMoving] = useState<{ key: string; opens: boolean } | null>(null)
  const toggle = useCallback(
    (key: string) => {
      const next = new Set(unfolded)
      const opens = !next.delete(key)
      if (opens) {
        next.add(key)
      }
      setUnfolded(next)
      setMoving({ key, opens })
    },
    [unfolded]
  )
  useEffect(() => {
    if (moving === null) {
      return
    }
    const timer = setTimeout(() => setMoving(null), foldHoldMs(false))
    return () => clearTimeout(timer)
  }, [moving])
  const closingKey = moving && !moving.opens ? moving.key : null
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
      const { shown, folded: hidden } = splitInactiveWorkspaces(section.data, now, held)
      if (hidden.length === 0) {
        return section
      }
      counts.set(section.key, hidden.length)
      shownCounts.set(section.key, shown.length)
      // Opened rows go after the rest, where the eye already is, not back in their sorted places.
      const older = unfolded.has(section.key)
        ? hidden
        : closingKey === section.key
          ? hidden.slice(0, FOLD_ANIMATED_ROWS)
          : []
      return { ...section, data: [...shown, ...older] }
    })
    return { folded, counts, shownCounts }
  }, [enabled, sections, now, unfolded, held, closingKey])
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
      moving?.key === section.key && index >= (shownCounts.get(section.key) ?? Infinity)
        ? moving.opens
          ? 'unfolding'
          : 'folding'
        : 'shown',
    [moving, shownCounts]
  )
  return { sections: folded, renderFooter, phaseOf }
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
