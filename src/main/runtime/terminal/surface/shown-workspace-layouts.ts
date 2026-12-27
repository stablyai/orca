// A workspace as the layout stream last sent it: its projection with live titles and start facts laid over.

import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  diffJsonValues,
  formatOracleMismatch,
  LayoutCacheOracleError
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { sameJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffClosedTerminalTabs,
  type ClosedTerminalTabChanges
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-closed-tabs'
import {
  diffPublishedLayouts,
  indexPublishedLayout,
  type IndexedLayoutRecords,
  type WorkspaceLayoutRecordChange
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { withLiveTitles } from './published-pane-live-titles'
import { paneStartFactsOf, withPaneStartFacts, type PaneFactSources } from './pane-start-statuses'
import {
  diffSameProjectionLiveFacts,
  hasUniqueKeys,
  sameLiveFacts,
  type LiveFacts
} from './shown-live-fact-diff'
import type { ProjectedLayout } from './workspace-layout-projection'

export type ShownLayout = {
  /** The projection this was laid over; a workspace whose projection and panes are unchanged needs no recheck. */
  projected: ProjectedLayout
  facts: LiveFacts
  layout: PublishedWorkspaceLayout
  /** Null sends a whole layout; otherwise index records lazily on the next diff. */
  records?: IndexedLayoutRecords | null
}

export type LiveFactSources = PaneFactSources & { liveTitle: (ptyId: string) => string | null }

/** Each pane's terminal and pane key: the refs a live title or start fact changes under. A shared value only rechecks one more workspace. */
function liveRefsOf({ layout }: ProjectedLayout): string[] {
  return layout.tabs.flatMap((tab) =>
    (tab.terminal?.panes ?? []).flatMap((pane) => [
      `${tab.entityId}:${pane.leafId}`,
      ...(pane.ptyId ? [pane.ptyId] : [])
    ])
  )
}

export type WindowCloseChanges = Map<string, ClosedTerminalTabChanges>

type ShownLayouts = ReverseIndexedMap<string, ShownLayout, string>

const sameProjected = (left: ProjectedLayout, right: ProjectedLayout): boolean =>
  left === right || sameJson(left.layout, right.layout)

/** Shown layouts by workspace key, resolving a changed terminal or pane key to the workspaces showing it. */
export function shownLayouts(): ShownLayouts {
  return new ReverseIndexedMap(
    (shown) => liveRefsOf(shown.projected),
    (previous, next) => sameProjected(previous.projected, next.projected)
  )
}

function liveFactsOf(layout: PublishedWorkspaceLayout, sources: LiveFactSources): LiveFacts {
  const titles = layout.tabs.flatMap((tab) =>
    (tab.terminal?.panes ?? []).map((pane) => (pane.ptyId ? sources.liveTitle(pane.ptyId) : null))
  )
  // A pane's start facts are live state, laid over as its title is.
  const starts = paneStartFactsOf(layout, sources)
  return { titles, starts }
}

function laid(
  layout: PublishedWorkspaceLayout,
  { titles, starts }: LiveFacts
): PublishedWorkspaceLayout {
  const titled = withLiveTitles(layout, titles)
  return starts ? withPaneStartFacts(titled, starts) : titled
}

/** `projected` with its live state laid over; null when `previous` already shows exactly that. */
function layLiveFacts(
  projected: ProjectedLayout,
  sources: LiveFactSources,
  previous: ShownLayout | undefined
): ShownLayout | null {
  const facts = liveFactsOf(projected.layout, sources)
  if (
    previous !== undefined &&
    sameProjected(previous.projected, projected) &&
    sameLiveFacts(previous.facts, facts)
  ) {
    return null
  }
  return { projected, facts, layout: laid(projected.layout, facts) }
}

/**
 * Recheck the workspaces that can differ from what was shown and apply the result to `shown`:
 * those showing a changed ref, and after a reprojection those whose projected layout changed.
 */
export function updateShownLayouts(
  shown: ShownLayouts,
  next: ReadonlyMap<string, ProjectedLayout>,
  sources: LiveFactSources,
  {
    liveRefs,
    reprojected,
    recheckAll,
    changedKeys,
    diffCloses
  }: {
    liveRefs: ReadonlySet<string>
    reprojected: boolean
    recheckAll: boolean
    changedKeys?: ReadonlySet<string> | null
    /** Only desktop windows receive close records. */
    diffCloses: boolean
  }
): {
  closedTabs: WindowCloseChanges
  removed: string[]
  changed: Map<string, { previous?: ShownLayout; current: ShownLayout }>
} {
  const titled = new Set<string>()
  for (const ref of liveRefs) {
    for (const key of shown.keysFor(ref)) {
      titled.add(key)
    }
  }
  const closedTabs: WindowCloseChanges = new Map()
  const removed: string[] = []
  const changed = new Map<string, { previous?: ShownLayout; current: ShownLayout }>()
  const recheck = (key: string, projected: ProjectedLayout): void => {
    const previous = shown.get(key)
    // A close can land after the tab has already left the public layout.
    if (diffCloses && previous && previous.projected !== projected) {
      const delta = diffClosedTerminalTabs(
        previous.projected.closedTerminalTabs,
        projected.closedTerminalTabs
      )
      if (delta) {
        closedTabs.set(key, delta)
      }
    }
    if (
      !recheckAll &&
      !titled.has(key) &&
      previous !== undefined &&
      sameProjected(previous.projected, projected)
    ) {
      // The same layout under a newer projection object; its panes and live state are unchanged.
      previous.projected = projected
      return
    }
    const current = layLiveFacts(projected, sources, previous)
    if (current) {
      changed.set(key, { previous, current })
    } else if (previous) {
      previous.projected = projected
    }
  }
  if (reprojected && !recheckAll && changedKeys != null) {
    const candidates = titled.size > 0 ? new Set([...changedKeys, ...titled]) : changedKeys
    for (const key of candidates) {
      const projected = next.get(key)
      if (!projected) {
        if (shown.has(key)) {
          removed.push(key)
        }
      } else if (shown.get(key)?.projected !== projected || titled.has(key)) {
        recheck(key, projected)
      }
    }
  } else if (reprojected || recheckAll) {
    recordLayoutFallback('shown_layouts.full_scan')
    for (const key of shown.keys()) {
      if (!next.has(key)) {
        removed.push(key)
      }
    }
    for (const [key, projected] of next) {
      if (shown.get(key)?.projected !== projected || recheckAll || titled.has(key)) {
        recheck(key, projected)
      }
    }
  } else {
    for (const key of titled) {
      const projected = next.get(key)
      if (projected) {
        recheck(key, projected)
      }
    }
  }
  // Changes apply only once every recheck succeeded, so a failed one leaves `shown` showing what was last sent.
  for (const key of removed) {
    shown.delete(key)
  }
  for (const [key, { current }] of changed) {
    shown.set(key, current)
  }
  return { removed, changed, closedTabs }
}

export function laidLayout(
  layout: PublishedWorkspaceLayout,
  sources: LiveFactSources
): PublishedWorkspaceLayout {
  return laid(layout, liveFactsOf(layout, sources))
}

export function shownRecordsOf(shown: ShownLayout): IndexedLayoutRecords | null {
  if (shown.records === undefined) {
    shown.records = indexPublishedLayout(shown.layout)
  }
  return shown.records
}

export function diffShownWorkspaceChanges(
  removed: readonly string[],
  changed: ReadonlyMap<string, { previous?: ShownLayout; current: ShownLayout }>
): WorkspaceLayoutRecordChange[] {
  const workspaces: WorkspaceLayoutRecordChange[] = removed.map((key) => ({
    key,
    change: 'removed'
  }))
  for (const [key, { previous, current }] of changed) {
    let change: WorkspaceLayoutRecordChange | null
    if (!previous) {
      change = { key, change: 'layout', layout: current.layout }
    } else if (
      previous.projected === current.projected &&
      hasUniqueKeys(current.projected.layout)
    ) {
      change = diffSameProjectionLiveFacts(key, previous, current)
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isMainLayoutCacheOracleEnabled()
      ) {
        const expected = diffPublishedLayouts(
          key,
          indexPublishedLayout(previous.layout),
          indexPublishedLayout(current.layout),
          current.layout
        )
        const diffs = diffJsonValues('shownLiveFactDiff', change, expected)
        if (diffs.length > 0) {
          throw new LayoutCacheOracleError(
            formatOracleMismatch('main-shown-live-fact-diff-parity', `key=${key}`, diffs)
          )
        }
      }
    } else {
      change = diffPublishedLayouts(
        key,
        shownRecordsOf(previous),
        shownRecordsOf(current),
        current.layout
      )
    }
    if (change) {
      workspaces.push(change)
    }
  }
  return workspaces
}
