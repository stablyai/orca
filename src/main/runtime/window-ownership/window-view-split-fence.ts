// §3.3/J4: in a split workspace each window writes the view of its own groups only. Main applies a view
// record by replacing a workspace's entries, so a split workspace's record is merged here: the sender's
// entries for its groups' tabs, files and panes, and main's current entries for every other window's.

import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import { leafIdsOf } from '../../../shared/workspace-layout/commands/workspace-layout-command-steps'
import {
  editorFileKey,
  editorTabFile
} from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { loadWorkspaceLayoutWithoutReport } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '../../../shared/workspace-layout/layout-fallback-counters'
import {
  loadTiedSlice,
  tieWorkspaces
} from '../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import type { LoadedWorkspaceLayout } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  fenceWindowViewRecordByWorkspace,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import { preserveUnhydratedWorkspaceViews } from './window-view-unhydrated-preserve'
import type { SavedPartitionCacheOwner } from '../terminal/surface/saved-partition-layout-cache'

export type WorkspaceShareLookup = (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare

/** What a window draws of one split workspace, by every key a view map uses. */
type SplitShare = {
  readonly groups: ReadonlySet<string>
  readonly tabs: ReadonlySet<string>
  readonly rows: ReadonlySet<string>
  readonly leaves: ReadonlySet<string>
  readonly files: ReadonlySet<string>
  readonly browserTabs: ReadonlySet<string>
  /** Every row and leaf of the workspace, which main's replace drops for it. */
  readonly allRows: readonly string[]
  readonly allLeaves: readonly string[]
}

function splitShareOf(workspace: WorkspaceLayout, groupIds: ReadonlySet<string>): SplitShare {
  const tabs = new Set(
    workspace.groups.filter((g) => groupIds.has(g.id)).flatMap((group) => group.tabOrder)
  )
  const allRows: string[] = []
  const allLeaves: string[] = []
  const share = {
    groups: groupIds,
    tabs,
    rows: new Set<string>(),
    leaves: new Set<string>(),
    files: new Set<string>(),
    browserTabs: new Set<string>(),
    allRows,
    allLeaves
  }
  for (const tab of workspace.tabs) {
    const mine = tabs.has(tab.id)
    if (tab.kind === 'terminal') {
      share.allRows.push(tab.entityId)
      const leaves = leafIdsOf(tab)
      share.allLeaves.push(...leaves)
      if (mine) {
        share.rows.add(tab.entityId)
        leaves.forEach((leaf) => share.leaves.add(leaf))
      }
    } else if (mine && tab.kind === 'browser') {
      share.browserTabs.add(tab.entityId)
    } else if (mine) {
      const file = editorTabFile(workspace, tab.entityId)
      if (file) {
        share.files.add(editorFileKey(file))
      }
    }
  }
  return share
}

/** Main's entries where the sender does not draw them, the sender's where it does. */
function merged<T>(
  current: Record<string, T> | undefined,
  sent: Record<string, T> | undefined,
  keys: readonly string[] | undefined,
  mine: ReadonlySet<string>
): Record<string, T> {
  const out: Record<string, T> = {}
  const keep = (key: string, value: T) =>
    Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true })
  for (const key of keys ?? Object.keys(current ?? {})) {
    if (!mine.has(key) && current && Object.hasOwn(current, key)) {
      keep(key, current[key]!)
    }
  }
  for (const [key, value] of Object.entries(sent ?? {})) {
    if (mine.has(key)) {
      keep(key, value)
    }
  }
  return out
}

function withWorkspaceEntry<T>(
  map: Record<string, Record<string, T>> | undefined,
  key: string,
  value: Record<string, T>
): Record<string, Record<string, T>> {
  return { ...map, [key]: value }
}

/** Merge one split workspace's entries into the fenced record. */
function mergeSplitWorkspace(
  fenced: WindowViewRecord,
  record: WindowViewRecord,
  key: string,
  share: SplitShare,
  main: LoadedWorkspaceLayout
): WindowViewRecord {
  const { desktopView: view, facts } = main
  const next: WindowViewRecord = {
    ...fenced,
    workspaces: fenced.workspaces.includes(key) ? fenced.workspaces : [...fenced.workspaces, key]
  }
  const perWorkspace = <T>(
    base: Record<string, Record<string, T>> | undefined,
    sent: Record<string, Record<string, T>> | undefined,
    current: Record<string, Record<string, T>>,
    mine: ReadonlySet<string>
  ) => withWorkspaceEntry(base, key, merged(current[key], sent?.[key], undefined, mine))
  return {
    ...next,
    ...(record.groups
      ? { groups: perWorkspace(next.groups, record.groups, view.groups, share.groups) }
      : {}),
    ...(record.lastFocusedAt
      ? {
          lastFocusedAt: perWorkspace(
            next.lastFocusedAt,
            record.lastFocusedAt,
            view.lastFocusedAt,
            share.tabs
          )
        }
      : {}),
    ...(record.editorDrafts
      ? {
          editorDrafts: perWorkspace(
            next.editorDrafts,
            record.editorDrafts,
            view.editorDrafts,
            share.files
          )
        }
      : {}),
    ...(record.tabLabels
      ? { tabLabels: perWorkspace(next.tabLabels, record.tabLabels, facts.tabLabels, share.tabs) }
      : {}),
    ...(record.browserTabs
      ? {
          browserTabs: perWorkspace(
            next.browserTabs,
            record.browserTabs,
            facts.browserTabs,
            share.browserTabs
          )
        }
      : {}),
    ...(record.panes
      ? { panes: { ...next.panes, ...merged(view.panes, record.panes, share.allRows, share.rows) } }
      : {}),
    ...(record.terminalRows
      ? {
          terminalRows: {
            ...next.terminalRows,
            ...merged(facts.terminalRows, record.terminalRows, share.allRows, share.rows)
          }
        }
      : {}),
    ...(record.scrollback
      ? {
          scrollback: {
            ...next.scrollback,
            ...merged(facts.scrollback, record.scrollback, share.allLeaves, share.leaves)
          }
        }
      : {})
  }
}

/**
 * The record a sender may write for the split workspaces it sent: each one it draws part of is kept,
 * merged with main's entries for the other windows' groups. Other workspaces keep the workspace fence.
 */
export function fenceSplitWorkspaceViews(
  stored: WorkspaceSessionState,
  record: WindowViewRecord | undefined,
  fenced: WindowViewRecord | undefined,
  hostId: string | null | undefined,
  senderWindowKey: string,
  shareOf: WorkspaceShareLookup | undefined
): WindowViewRecord | undefined {
  if (!record || !fenced || !shareOf) {
    return fenced
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const shares = new Map<string, ReadonlySet<string>>()
  for (const key of record.workspaces) {
    const share = shareOf(
      senderWindowKey,
      workspaceIdentityOf(partition, normalizeWorkspaceSessionKeyToWorkspaceId(key))
    )
    if (share.kind === 'groups') {
      shares.set(key, share.groupIds)
    } else if (share.kind === 'none') {
      shares.set(key, new Set())
    }
  }
  const split = [...shares].filter(
    ([key, groups]) => groups.size > 0 || fenced.workspaces.includes(key)
  )
  if (split.length === 0) {
    return fenced
  }
  const ctx = nameBasedLoadContext()
  const splitKeys = split.map(([key]) => key)
  const tied = tieWorkspaces([stored], splitKeys, [], partition)
  // Load only the split workspaces (and any workspace sharing refs with them) instead of the whole partition.
  const sliced = tied ? loadTiedSlice(partition, stored, tied, ctx, { forRead: true }) : null
  if (!sliced) {
    recordLayoutFallback('window_view_fence.split_whole_load')
  }
  const main = sliced?.loaded ?? loadWorkspaceLayoutWithoutReport(partition, stored, ctx)
  let next = fenced
  for (const [key, groupIds] of split) {
    const workspace = main.layout.workspaces[key]
    next = workspace
      ? mergeSplitWorkspace(next, record, key, splitShareOf(workspace, groupIds), main)
      : next
  }
  return next
}

/** Fence a WindowViewRecord so a sender only writes view/facts for workspaces it owns, or in a split
 * workspace for the groups it draws (§3.3). */
export function fenceWindowViewRecord(
  stored: WorkspaceSessionState,
  record: WindowViewRecord | undefined,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean,
  shareOf?: WorkspaceShareLookup,
  cacheOwner?: SavedPartitionCacheOwner | null,
  canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
): WindowViewRecord | undefined {
  const fenced = fenceWindowViewRecordByWorkspace(
    stored,
    record,
    hostId,
    senderWindowKey,
    ownerOf,
    hasSecondaryClaims,
    cacheOwner
  )
  const splitFenced = fenceSplitWorkspaceViews(
    stored,
    record,
    fenced,
    hostId,
    senderWindowKey,
    shareOf
  )
  return preserveUnhydratedWorkspaceViews(stored, splitFenced, hostId, canDropStoredWorkspace)
}
