// Full builds read window view/facts through save/Loader; workspace builds use store records. Both run restore builders only for named workspaces, merging records via workspace-layout-frame-store-patch.

import {
  recordDraft,
  tabBucketDraft,
  type RecordDraft
} from '@/store/record-transitions/keyed-record-transitions'
import { getTerminalTab } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { createDraftOverlay } from '@/store/status-transaction/draft-overlay'
import { withoutOtherDesktopsOwnTabs } from './other-desktop-browser-tabs'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  buildLayoutFrameSlices,
  type LayoutFrameSliceInput
} from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import {
  buildLayoutFrameStorePatch,
  terminalLayoutsPatch
} from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { droppedTerminalTabRecordsPatch } from '@/store/workspace-layout/frames/frame-dropped-terminal-tab-records'
import { terminalLayoutsWithFrameBindings } from './workspace-layout-frame-bindings'
import type { FrameTitleChanges } from './frame-title-changes'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  frameRowLiveBindingsPatch,
  type LocalRetirements,
  type LocalWorkspace,
  noteLocalRecord,
  createLocalPaneObservations
} from './frame-row-live-bindings'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { layoutViewAndFactsOfStore } from '@/store/workspace-layout/frames/workspace-layout-frame-store-view'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { buildUnifiedTabSessionData } from '@/lib/workspace/persistence/workspace-session-unified-tabs'
import { splitWorkspaceSessionByHost } from '@/lib/workspace/persistence/workspace-session-host-split'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { loadWorkspaceLayoutWithoutReport } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { withPendingTabFacts } from '../intents/layout-owner-pending-tab-facts'
import { heldWithLocalEmptyGroups } from '../server/empty-group-holders'

/** What the window's own commands hold as drawn; see buildLayoutFrameStorePatch. */
export type LayoutFrameBuildHolds = {
  keepsTerminalLayout: (tabId: string) => boolean
  newRowFields: (tabId: string) => Partial<TerminalTab> | null
  held: HeldDrawnTabs
  /** Main's own frames hide every tab another desktop hosts (its client row shows it); a server's, only other desktops' own tabs. */
  hidesHosted: 'desktopOnly' | 'everyHosted'
  /** A paired server's frames bind each row to its live terminal before the pane mounts. */
  bindsRows?: boolean
}

export type LayoutFrameBuildPatch = Partial<AppState>

/** A bucket, not a host: the view read-back routes the workspaces a build skips here. */
const OTHER_WORKSPACES: ExecutionHostId = 'runtime:frame-sync-other-workspaces'

function sliceInput(
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  { view, facts }: { view: DesktopLayoutView; facts: LayoutContentFacts },
  holds: LayoutFrameBuildHolds
): LayoutFrameSliceInput {
  return {
    // A removed workspace builds empty, so its records leave the store.
    layouts: Object.fromEntries(
      keys.flatMap((key) =>
        cache[key]
          ? [
              [
                key,
                withoutOtherDesktopsOwnTabs(
                  cache[key],
                  readBrowserClientHostId(),
                  holds.hidesHosted
                )
              ]
            ]
          : []
      )
    ),
    // A tab this window asked main to open draws with the window's facts for it.
    facts: withPendingTabFacts(facts, keys),
    view
  }
}

function patchFromSlices(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  viewAndFacts: { view: DesktopLayoutView; facts: LayoutContentFacts },
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  const built = buildLayoutFrameSlices(sliceInput(cache, keys, viewAndFacts, holds))
  return buildLayoutFrameStorePatch(
    state,
    built,
    keys,
    holds.keepsTerminalLayout,
    holds.newRowFields,
    heldWithLocalEmptyGroups(state, keys, holds.held)
  )
}

/** Full build repairs restored legacy shapes on startup, reopened streams and newly seen workspaces. */
export function fullLayoutFrameBuildPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  const built = new Set(keys)
  const own = splitWorkspaceSessionByHost(
    { ...buildWorkspaceSessionPayload(state), ...buildUnifiedTabSessionData(state) },
    (key) => (built.has(key) ? LOCAL_EXECUTION_HOST_ID : OTHER_WORKSPACES)
  )[LOCAL_EXECUTION_HOST_ID]!
  const { facts, desktopView } = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    own,
    nameBasedLoadContext()
  )
  // As the workspace build: the saved view drops empty split groups and staged browser tabs the window holds.
  const view = {
    ...desktopView,
    activeGroupIdByWorktree: state.activeGroupIdByWorktree,
    activeBrowserTabIdByWorktree: state.activeBrowserTabIdByWorktree
  }
  return patchFromSlices(state, cache, keys, { view, facts }, holds)
}

export function workspaceLayoutFrameBuildPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  return patchFromSlices(state, cache, keys, layoutViewAndFactsOfStore(state, keys), holds)
}

/** What one flush builds; a `rebound` workspace whose bindings only a build shows joins `workspaceBuilt`.
 *  Rebound workspaces' tab title changes land in `titles`. */
export type LayoutFrameFlushBuilds = {
  fullBuilt: readonly string[]
  workspaceBuilt: string[]
  rebound: readonly string[]
  titles?: FrameTitleChanges
  retiredLocalPtyIds?: LocalRetirements
}

export function hasPatchKeys(patch: Partial<AppState>): boolean {
  for (const key in patch) {
    if (Object.hasOwn(patch, key)) {
      return true
    }
  }
  return false
}

/** One flush's builds as one store patch: each build reads the store as the one before left it. */
export function layoutFrameFlushPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  { fullBuilt, workspaceBuilt, rebound, titles, retiredLocalPtyIds }: LayoutFrameFlushBuilds,
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  let patch: LayoutFrameBuildPatch =
    fullBuilt.length > 0 ? fullLayoutFrameBuildPatch(state, cache, fullBuilt, holds) : {}
  let patchHasKeys = hasPatchKeys(patch)
  const fastPatchedKeys: string[] = []
  if (rebound.length > 0) {
    const current = patchHasKeys ? createDraftOverlay(state, patch) : state
    let layouts = current.terminalLayoutsByTabId
    for (const key of rebound) {
      const layout = cache[key]
      const next =
        layout && terminalLayoutsWithFrameBindings(current, layouts, key, layout, holds, titles)
      if (next) {
        layouts = next
        fastPatchedKeys.push(key)
      } else {
        workspaceBuilt.push(key)
      }
    }
    const reboundPatch = terminalLayoutsPatch(current, layouts)
    if (hasPatchKeys(reboundPatch)) {
      const retiredPatch = droppedTerminalTabRecordsPatch(
        current,
        createDraftOverlay(current, reboundPatch),
        fastPatchedKeys
      )
      const combined = { ...retiredPatch, ...reboundPatch }
      patch = patchHasKeys ? { ...patch, ...combined } : combined
      patchHasKeys = true
    }
  }
  if (workspaceBuilt.length > 0) {
    const current = patchHasKeys ? createDraftOverlay(state, patch) : state
    const builtPatch = workspaceLayoutFrameBuildPatch(current, cache, workspaceBuilt, holds)
    if (hasPatchKeys(builtPatch)) {
      patch = patchHasKeys ? { ...patch, ...builtPatch } : builtPatch
      patchHasKeys = true
    }
  }
  if (retiredLocalPtyIds?.size && !holds.bindsRows) {
    const current = patchHasKeys ? createDraftOverlay(state, patch) : state
    const retired = frameRetiredLocalRowBindingsPatch(current, retiredLocalPtyIds)
    return hasPatchKeys(retired) ? { ...patch, ...retired } : patch
  }
  if (holds.bindsRows) {
    const keys = [...fullBuilt, ...workspaceBuilt, ...fastPatchedKeys]
    if (keys.length > 0) {
      const current = patchHasKeys ? createDraftOverlay(state, patch) : state
      const isHeld = (key: string, tabId: string): boolean =>
        holds.keepsTerminalLayout(tabId) || holds.held.isTabHeld(key, tabId)
      const boundPatch = frameRowLiveBindingsPatch(
        current,
        cache,
        keys,
        isHeld,
        state.terminalLayoutsByTabId
      )
      if (hasPatchKeys(boundPatch)) {
        patch = patchHasKeys ? { ...patch, ...boundPatch } : boundPatch
      }
    }
  }
  return patch
}

/** Only main's proven predecessors can leave the local list. A sibling may still own one. */
export function frameRetiredLocalRowBindingsPatch(
  state: Pick<AppState, 'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>,
  retired: LocalRetirements,
  include: (key: string) => boolean = () => true
): LayoutFrameBuildPatch {
  let tabs: RecordDraft<TerminalTab[]> | undefined
  let lists: RecordDraft<string[]> | undefined
  for (const [key, candidates] of retired) {
    const rows = include(key) ? state.tabsByWorktree[key] : undefined
    if (!rows) {
      continue
    }
    let nextRows: TerminalTab[] | undefined
    for (const [tabId, { rowIndex, ids }] of candidates) {
      // Optimistic placement can differ from main's terminal order.
      const row =
        rows[rowIndex]?.id === tabId ? rows[rowIndex] : getTerminalTab(state.tabsByWorktree, tabId)
      const current = state.ptyIdsByTabId[tabId]
      if (!row || (!ids.includes(row.ptyId ?? '') && !current?.some((id) => ids.includes(id)))) {
        continue
      }
      const index = rows[rowIndex] === row ? rowIndex : rows.indexOf(row)
      if (index < 0) {
        continue
      }
      const bound = Object.values(state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {})
      const obsolete = (id: string) => ids.includes(id) && !bound.includes(id)
      const remaining = current?.some(obsolete) ? current.filter((id) => !obsolete(id)) : current
      if (remaining && remaining !== current) {
        lists ??= recordDraft(state.ptyIdsByTabId)
        lists.set(tabId, remaining)
      }
      if (row.ptyId && obsolete(row.ptyId)) {
        nextRows ??= rows.slice()
        nextRows[index] = { ...row, ptyId: remaining?.at(-1) ?? null }
      }
    }
    if (nextRows) {
      tabs ??= tabBucketDraft(state.tabsByWorktree)
      tabs.set(key, nextRows)
    }
  }
  return {
    ...(tabs ? { tabsByWorktree: tabs.finish() } : {}),
    ...(lists ? { ptyIdsByTabId: lists.finish() } : {})
  }
}

export function createLocalPaneRetirementTracker() {
  const observed = new Map<string, LocalWorkspace>()
  let streamEpoch: string | undefined
  function reset(epoch?: string): void {
    observed.clear()
    streamEpoch = epoch
  }
  function noteFrame(frame: WorkspaceLayoutChangeFrame): void {
    if (frame.type === 'snapshot' || (frame.type === 'records' && streamEpoch !== frame.epoch)) {
      reset(frame.epoch)
    } else if (frame.type === 'workspace') {
      const ws = observed.get(frame.key)
      if (ws) {
        ws.rebuild = true
      }
    } else if (frame.type === 'removed') {
      observed.delete(frame.key)
    } else {
      for (const change of frame.workspaces) {
        const ws = observed.get(change.key)
        if (change.change === 'removed') {
          observed.delete(change.key)
        } else if (ws && !ws.rebuild) {
          noteLocalRecord(ws, change)
        }
      }
    }
  }
  return {
    ...createLocalPaneObservations(observed),
    reset,
    clear: () => observed.clear(),
    leafCount: (key: string) => observed.get(key)?.leaves.size ?? 0,
    noteFrame
  }
}
