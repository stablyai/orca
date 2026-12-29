import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAgentSpinnerActive } from '../../agents/presentation/agent-spinner-visibility'
import { FOLD_ANIMATED_ROWS, foldHoldMs, type FoldPhase } from '../../components/list/section-fold'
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
import {
  getMobileWorkspaceLineageChildren,
  type MobileLineageScope
} from '../../worktree/agent-lineage/mobile-workspace-lineage'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import { SimpleMoreRow } from './SimpleSectionHeading'
import {
  inactiveFoldCutoff,
  inactiveFoldThresholds,
  latestDescendantActivityAt,
  splitInactiveWorkspaces
} from './simple-workspace-fold'

const EMPTY_THRESHOLDS: readonly number[] = []
const hasPendingThreshold = (cutoff: number): boolean => cutoff !== Infinity

/** Folds each section's untouched workspaces under a "N more" row; a search lists everything. */
export function useInactiveFolds(
  sections: readonly Section[],
  enabled: boolean,
  /** A row the fold must leave shown, e.g. a collapsed parent whose child needs you. */
  held?: (item: WorkspaceListItem) => boolean,
  reduced = false,
  /** Newest activity among the children a collapsed parent hides. */
  hiddenActivityAt?: (item: WorkspaceListItem) => number | null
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
    const timer = setTimeout(() => setMoving(null), foldHoldMs(reduced))
    return () => clearTimeout(timer)
  }, [moving, reduced])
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
      const { shown, folded: hidden } = splitInactiveWorkspaces(
        section.data,
        cutoff,
        held,
        hiddenActivityAt
      )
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
  }, [enabled, sections, cutoff, unfolded, held, hiddenActivityAt, closingKey])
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
  return useMemo(
    () => ({ sections: folded, renderFooter, phaseOf }),
    [folded, renderFooter, phaseOf]
  )
}

/** What a collapsed parent's children line and the inactive fold need to know about its children.
 *  Parents resolve as the list nests them, folder workspaces included. */
export function useLineageChildFacts(
  rows: readonly Worktree[],
  keyOf: (row: Worktree) => string,
  scopeOf?: (row: Worktree) => MobileLineageScope | undefined
): {
  /** Children that need the user, keyed by `keyOf(parent)`. */
  childrenNeedingYou: ReadonlyMap<string, number>
  hiddenActivityAt: (item: WorkspaceListItem) => number | null
} {
  return useMemo(() => {
    const childrenByParent = getMobileWorkspaceLineageChildren(
      rows,
      undefined,
      undefined,
      undefined,
      scopeOf
    )
    const childrenByKey = new Map<string, readonly Worktree[]>()
    const childrenNeedingYou = new Map<string, number>()
    for (const row of rows) {
      const children = childrenByParent.get(getWorktreeRowIdentity(row))
      if (!children) {
        continue
      }
      const key = keyOf(row)
      childrenByKey.set(key, children)
      const needing = children.filter(
        (child) => hasWorktreeAgentState(child) && getWorktreeDotStatus(child) === 'permission'
      ).length
      if (needing > 0) {
        childrenNeedingYou.set(key, needing)
      }
    }
    const hiddenActivityAt = ({ row }: WorkspaceListItem): number | null =>
      latestDescendantActivityAt(keyOf(row), childrenByKey, keyOf)
    return { childrenNeedingYou, hiddenActivityAt }
  }, [rows, keyOf, scopeOf])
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
