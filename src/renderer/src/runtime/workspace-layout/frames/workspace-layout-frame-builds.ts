// Full builds read window view/facts through save/Loader; workspace builds use store records. Both run restore builders only for named workspaces, merging records via workspace-layout-frame-store-patch.

import { createDraftOverlay } from '@/store/status-transaction/draft-overlay'
import { withoutOtherDesktopsOwnTabs } from './other-desktop-browser-tabs'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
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
import {
  frameRetiredLocalRowBindingsPatch,
  frameRowLiveBindingsPatch
} from './frame-row-live-bindings'
import type { FrameTitleChanges } from './frame-title-changes'
import type { WorkspaceLayoutChangeFrame } from '#shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  type LocalRetirements,
  type LocalWorkspace,
  noteLocalRecord,
  createLocalPaneObservations
} from './frame-local-pane-observations'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { layoutViewAndFactsOfStore } from '@/store/workspace-layout/frames/workspace-layout-frame-store-view'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { buildUnifiedTabSessionData } from '@/lib/workspace/persistence/workspace-session-unified-tabs'
import { splitWorkspaceSessionByHost } from '@/lib/workspace/persistence/workspace-session-host-split'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { LayoutFrameSource } from './layout-frame-stream'
import {
  arrivingEditorFiles,
  marksWorkspaceMissing
} from '@/store/workspace-layout/frames/frame-editor-draft-patch'
import { withPendingTabFacts } from '../intents/layout-owner-pending-tab-facts'
import { heldWithLocalEmptyGroups } from '../server/empty-group-holders'
import { filesDrawnWithoutText, withUnknownTextsFirst } from '../server/stored-texts-known-here'

export { frameRetiredLocalRowBindingsPatch }

/** What the window's own commands hold as drawn; see buildLayoutFrameStorePatch. */
export type LayoutFrameBuildHolds = {
  keepsTerminalLayout: (tabId: string) => boolean
  newRowFields: (tabId: string) => Partial<TerminalTab> | null
  held: HeldDrawnTabs
  /** Main's own frames hide every tab another desktop hosts (its client row shows it); a server's, only other desktops' own tabs. */
  hidesHosted: 'desktopOnly' | 'everyHosted'
  /** A paired server's frames bind each row to its live terminal before the pane mounts. */
  bindsRows?: boolean
  /** A paired server's frames bring an unsaved text only when its tab arrives from another window. */
  draftsOnArrivalOnly?: boolean
  arrivingFiles?: LayoutFrameSource['arrivingFiles']
  isShownInAnotherWindow?: (workspaceKey: string, isFileElsewhere?: boolean) => boolean
  /** The layout last drawn here named no other window that shows the file. */
  showedFileAlone?: (workspaceKey: string, filePath: string) => boolean
  /** Reconcile a paired server's published layout onto this computer's local split layout. */
  projectRemoteLayout?: (
    workspaceKey: string,
    layout: PublishedWorkspaceLayout,
    view: DesktopLayoutView
  ) => { layout: PublishedWorkspaceLayout; view: DesktopLayoutView }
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
  // A newly opened desktop page has pending facts until its first frame draws it.
  const currentFacts = withPendingTabFacts(facts, keys)
  let currentView = view
  const layouts: Record<string, PublishedWorkspaceLayout> = {}
  // A removed workspace builds empty, so its records leave the store.
  for (const key of keys) {
    if (!cache[key]) {
      continue
    }
    const filtered = withoutOtherDesktopsOwnTabs(
      cache[key],
      readBrowserClientHostId(),
      holds.hidesHosted,
      holds.hidesHosted === 'desktopOnly' ? currentFacts : undefined,
      key
    )
    if (holds.projectRemoteLayout) {
      const projected = holds.projectRemoteLayout(key, filtered, currentView)
      layouts[key] = projected.layout
      currentView = projected.view
    } else {
      layouts[key] = filtered
    }
  }
  return {
    layouts,
    facts: currentFacts,
    view: currentView
  }
}

function patchFromSlices(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  viewAndFacts: { view: DesktopLayoutView; facts: LayoutContentFacts },
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  const slices = buildLayoutFrameSlices(sliceInput(cache, keys, viewAndFacts, holds))
  const built = holds.draftsOnArrivalOnly ? withUnknownTextsFirst(state, slices) : slices
  const isKeptByKeepMissingTexts = ({ worktreeId, runtimeEnvironmentId }: OpenFile): boolean =>
    !runtimeEnvironmentId && marksWorkspaceMissing(cache[worktreeId])
  return buildLayoutFrameStorePatch(
    state,
    built,
    keys,
    holds.keepsTerminalLayout,
    holds.newRowFields,
    heldWithLocalEmptyGroups(
      state,
      keys,
      holds.held,
      (key) =>
        key in cache &&
        !built.groupsByWorktree[key]?.length &&
        // Its tabs may sit in another window, in a main group with the root's id.
        !holds.isShownInAnotherWindow?.(key)
    ),
    holds.draftsOnArrivalOnly &&
      arrivingEditorFiles(
        state.unifiedTabsByWorktree,
        built.unifiedTabsByWorktree,
        keys,
        holds.arrivingFiles,
        filesDrawnWithoutText(state, built.editorDrafts)
      ),
    (file) => {
      const { worktreeId, filePath } = file
      const layout = cache[worktreeId]
      return (
        !layout ||
        isKeptByKeepMissingTexts(file) ||
        (holds.isShownInAnotherWindow?.(
          worktreeId,
          layout.filesInOtherWindows?.includes(filePath)
        ) ??
          false)
      )
    },
    // Both lists: two windows can lose the same file in one update, and then only the owner keeps its text.
    (file) =>
      !isKeptByKeepMissingTexts(file) &&
      cache[file.worktreeId]?.filesInOtherWindows?.includes(file.filePath) === false &&
      holds.showedFileAlone?.(file.worktreeId, file.filePath) === true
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
    {
      ...buildWorkspaceSessionPayload(state, { keepsPairedDesktopTabs: true }),
      ...buildUnifiedTabSessionData(state)
    },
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
type LayoutFrameFlushBuilds = {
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

export function createLocalPaneRetirementTracker() {
  const observed = new Map<string, LocalWorkspace>()
  let streamEpoch: string | undefined
  function reset(epoch?: string): void {
    observed.clear()
    streamEpoch = epoch
  }
  function clearPending(): void {
    for (const ws of observed.values()) {
      ws.dirty.clear()
      ws.releasePending = false
      ws.rebuild = true
    }
  }
  function noteFrame(frame: WorkspaceLayoutChangeFrame): void {
    if (
      (frame.type === 'snapshot' || frame.type === 'records') &&
      (!frame.epoch || streamEpoch !== frame.epoch)
    ) {
      reset(frame.epoch)
    } else if (frame.type === 'snapshot') {
      clearPending()
      const present = new Set(frame.workspaces.map(({ key }) => key))
      for (const key of observed.keys()) {
        if (!present.has(key)) {
          observed.delete(key)
        }
      }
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
    clearPending,
    leafCount: (key: string) => observed.get(key)?.leaves.size ?? 0,
    noteFrame
  }
}
