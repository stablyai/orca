import { useCallback, useMemo, useState } from 'react'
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
  const toggle = useCallback((key: string) => {
    setUnfolded((previous) => {
      const next = new Set(previous)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  }, [])
  const { folded, counts } = useMemo((): { folded: Section[]; counts: Map<string, number> } => {
    const counts = new Map<string, number>()
    if (!enabled) {
      return { folded: [...sections], counts }
    }
    const folded = sections.map((section) => {
      const { shown, folded: hidden } = splitInactiveWorkspaces(section.data, now)
      if (hidden.length === 0) {
        return section
      }
      counts.set(section.key, hidden.length)
      return unfolded.has(section.key) ? section : { ...section, data: shown }
    })
    return { folded, counts }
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
  return { sections: folded, renderFooter }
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
