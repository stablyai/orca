// Full builds read window view/facts through save/Loader; workspace builds use store records. Both run restore builders only for named workspaces, merging records via workspace-layout-frame-store-patch.

import { withoutOtherDesktopsOwnTabs } from './other-desktop-browser-tabs'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  buildLayoutFrameSlices,
  buildLayoutFrameTerminalSlices,
  type LayoutFrameSliceInput
} from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import {
  buildLayoutFrameStorePatch,
  terminalLayoutsPatch
} from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { terminalLayoutsWithFrameBindings } from './workspace-layout-frame-bindings'
import { frameRowLiveBindingsPatch } from './frame-row-live-bindings'
import { buildLayoutFrameTerminalPatch } from '@/store/workspace-layout/frames/frame-terminal-rows'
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
    holds.held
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
  return patchFromSlices(state, cache, keys, { view: desktopView, facts }, holds)
}

export function workspaceLayoutFrameBuildPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  return patchFromSlices(state, cache, keys, layoutViewAndFactsOfStore(state, keys), holds)
}

/** Terminal rows and pane trees alone for workspaces the frames list but the window does not draw. */
function listedRowsPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  const built = buildLayoutFrameTerminalSlices(
    sliceInput(cache, keys, layoutViewAndFactsOfStore(state, keys), holds)
  )
  return buildLayoutFrameTerminalPatch(state, built, keys, holds.keepsTerminalLayout)
}

/** What one flush builds; `rebound` tabs whose bindings only a build shows join `workspaceBuilt`. */
export type LayoutFrameFlushBuilds = {
  fullBuilt: readonly string[]
  workspaceBuilt: string[]
  rebound: ReadonlyMap<string, ReadonlySet<string>>
  /** Workspaces shown as terminal rows only (a server's unopened ones). */
  listed?: readonly string[]
}

/** One flush's builds as one store patch: each build reads the store as the one before left it. */
export function layoutFrameFlushPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  { fullBuilt, workspaceBuilt, rebound, listed = [] }: LayoutFrameFlushBuilds,
  holds: LayoutFrameBuildHolds
): LayoutFrameBuildPatch {
  let patch: LayoutFrameBuildPatch =
    fullBuilt.length > 0 ? fullLayoutFrameBuildPatch(state, cache, fullBuilt, holds) : {}
  if (rebound.size > 0) {
    let layouts = { ...state, ...patch }.terminalLayoutsByTabId
    for (const [key, tabIds] of rebound) {
      const layout = cache[key]
      const next = layout && terminalLayoutsWithFrameBindings(layouts, key, layout, tabIds)
      if (next) {
        layouts = next
      } else {
        workspaceBuilt.push(key)
      }
    }
    patch = { ...patch, ...terminalLayoutsPatch({ ...state, ...patch }, layouts) }
  }
  if (workspaceBuilt.length > 0) {
    patch = {
      ...patch,
      ...workspaceLayoutFrameBuildPatch({ ...state, ...patch }, cache, workspaceBuilt, holds)
    }
  }
  if (listed.length > 0) {
    patch = { ...patch, ...listedRowsPatch({ ...state, ...patch }, cache, listed, holds) }
  }
  if (holds.bindsRows) {
    const keys = [...fullBuilt, ...workspaceBuilt, ...rebound.keys(), ...listed]
    patch = { ...patch, ...frameRowLiveBindingsPatch({ ...state, ...patch }, cache, keys) }
  }
  return patch
}
