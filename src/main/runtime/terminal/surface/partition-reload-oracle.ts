// Compares partial partition reloads and incremental layout stream frames against full recomputes.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { getDecorativeTitleGateKey } from '../../../../shared/agent-status/title/agent-decorative-title-signature'
import {
  diffJsonValues,
  diffStringOrder,
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type {
  LoadedWorkspaceLayoutRead,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutRecordsFrame } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from './layout-cache-oracle-gate'
import type { ProjectedLayout } from './workspace-layout-projection'

function partitionFacts(loaded: LoadedWorkspaceLayoutRead) {
  const { tabLabels, terminalRows, scrollback, browserTabs } = loaded.facts
  return { tabLabels, terminalRows, scrollback, browserTabs }
}

/** Verify a partial partition reload matches a full-partition load and full workspace publication. */
export function verifyPartialPartitionReload(args: {
  hostId: WorkspaceSessionPartitionId
  session: WorkspaceSessionState
  context: WorkspaceLayoutLoadContext
  reloaded: LoadedWorkspaceLayoutRead
  published: ReadonlyMap<string, ProjectedLayout> | null
  written: ReadonlySet<string>
}): void {
  const { hostId, session, context, reloaded, published, written } = args
  if (workspaceKeys(session).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const full = loadWorkspaceLayoutWithoutReport(hostId, session, context)
  const diffs: string[] = []
  const orderDiff = diffStringOrder(
    'layout.workspaces.order',
    Object.keys(reloaded.layout.workspaces),
    Object.keys(full.layout.workspaces)
  )
  if (orderDiff) {
    diffs.push(orderDiff)
  }
  diffs.push(
    ...diffJsonValues('layout.workspaces', reloaded.layout.workspaces, full.layout.workspaces),
    ...diffJsonValues('desktopView', reloaded.desktopView, full.desktopView),
    ...diffJsonValues('facts', partitionFacts(reloaded), partitionFacts(full))
  )
  if (published) {
    const expectedPublished = new Map<string, PublishedWorkspaceLayout>()
    for (const [key, workspace] of Object.entries(full.layout.workspaces)) {
      expectedPublished.set(key, publishWorkspaceLayout(workspace, hostId))
    }
    const keyDiff = diffStringSets('published.keys', published.keys(), expectedPublished.keys())
    if (keyDiff) {
      diffs.push(keyDiff)
    }
    for (const [key, expectedLayout] of expectedPublished) {
      const actualLayout = published.get(key)?.layout
      if (actualLayout) {
        diffs.push(
          ...diffJsonValues(`published[${JSON.stringify(key)}]`, actualLayout, expectedLayout)
        )
      }
      if (diffs.length >= 8) {
        break
      }
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'partition-partial-reload',
      `host=${hostId} written=[${[...written].join(',')}]`,
      diffs
    )
  }
}

/** Verify an incrementally routed published map matches a full route across partitions. */
export function verifyIncrementalProjectionRoutes(
  actual: ReadonlyMap<string, ProjectedLayout>,
  expected: () => ReadonlyMap<string, ProjectedLayout>
): void {
  if (!isMainLayoutCacheOracleEnabled() || actual.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const full = expected()
  if (full.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const diffs: string[] = []
  const keyDiff = diffStringSets('published.keys', actual.keys(), full.keys())
  if (keyDiff) {
    diffs.push(keyDiff)
  }
  for (const key of new Set([...actual.keys(), ...full.keys()])) {
    if (diffs.length >= 8) {
      break
    }
    const actualLayout = actual.get(key)?.layout
    const expectedLayout = full.get(key)?.layout
    if (actualLayout !== expectedLayout) {
      diffs.push(
        ...diffJsonValues(`published[${JSON.stringify(key)}]`, actualLayout, expectedLayout)
      )
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'projection-incremental-routes',
      `actual=${actual.size} expected=${full.size}`,
      diffs
    )
  }
}

/** Fold decorative braille spinner ticks: terminal-title-tracker intentionally skips stream notifications on spinner-only ticks. */
function normalizeDecorativeLiveTitles(
  layout: PublishedWorkspaceLayout | undefined
): PublishedWorkspaceLayout | undefined {
  if (!layout) {
    return layout
  }
  return {
    ...layout,
    tabs: layout.tabs.map((tab) =>
      tab.terminal
        ? {
            ...tab,
            terminal: {
              ...tab.terminal,
              panes: tab.terminal.panes.map((pane) =>
                pane.liveTitle
                  ? {
                      ...pane,
                      liveTitle: getDecorativeTitleGateKey(pane.liveTitle, pane.liveTitle)
                    }
                  : pane
              )
            }
          }
        : tab
    )
  }
}

export function captureShownForOracle<T>(shown: ReadonlyMap<string, T>): Map<string, T> | null {
  return isMainLayoutCacheOracleEnabled() ? new Map(shown) : null
}

/** Verify the layout stream's shown state (and optional emitted frame) matches a fresh whole projection. */
export function verifyLayoutStreamState(
  shownEntries: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }>,
  fresh: () => ReadonlyMap<string, PublishedWorkspaceLayout>,
  reason: string,
  frame?: WorkspaceLayoutRecordsFrame,
  beforeEntries?: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }> | null
): void {
  if (!isMainLayoutCacheOracleEnabled() || shownEntries.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const shown = new Map([...shownEntries].map(([key, { layout }]) => [key, layout]))
  const before = beforeEntries
    ? new Map([...beforeEntries].map(([key, { layout }]) => [key, layout]))
    : undefined
  const expected = fresh()
  if (expected.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const diffs: string[] = []
  if (frame && before) {
    const applied = new Map(before)
    for (const change of frame.workspaces) {
      try {
        const next = applyWorkspaceLayoutRecordChange(applied.get(change.key), change)
        if (next) {
          applied.set(change.key, next)
        } else {
          applied.delete(change.key)
        }
      } catch (error) {
        diffs.push(`frame ${frame.seq}: ${change.key} failed to apply: ${String(error)}`)
      }
    }
    const keyDiff = diffStringSets(`frame[${frame.seq}].keys`, applied.keys(), expected.keys())
    if (keyDiff) {
      diffs.push(keyDiff)
    }
    for (const key of new Set([...applied.keys(), ...expected.keys()])) {
      if (diffs.length >= 8) {
        break
      }
      diffs.push(
        ...diffJsonValues(
          `frame[${frame.seq}][${JSON.stringify(key)}]`,
          normalizeDecorativeLiveTitles(applied.get(key)),
          normalizeDecorativeLiveTitles(expected.get(key))
        )
      )
    }
  }
  const shownKeyDiff = diffStringSets('shown.keys', shown.keys(), expected.keys())
  if (shownKeyDiff) {
    diffs.push(shownKeyDiff)
  }
  for (const key of new Set([...shown.keys(), ...expected.keys()])) {
    if (diffs.length >= 8) {
      break
    }
    diffs.push(
      ...diffJsonValues(
        `shown[${JSON.stringify(key)}]`,
        normalizeDecorativeLiveTitles(shown.get(key)),
        normalizeDecorativeLiveTitles(expected.get(key))
      )
    )
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'layout-stream-projection',
      frame ? `${reason} seq=${frame.seq}` : reason,
      diffs
    )
  }
}
