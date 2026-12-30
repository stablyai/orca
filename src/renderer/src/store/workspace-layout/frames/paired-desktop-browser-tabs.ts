// A paired desktop's own browser tab, streamed beside the tabs of another server's workspace. That
// server's frames never list it as a tab to draw, so they must not drop it either (#77165).

import {
  isLiveEnvironment,
  type RuntimeEnvironmentCatalogState
} from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import { isClosedTerminalAwaitingHost } from '@/runtime/web-session-tabs-sync/closing/frame-drawn-user-close'
import { heldServerTabs } from '@/store/repos/wsl-moved-folder-chats'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { omitStoredFields } from '../../../../../shared/workspace-layout/persistence/stored-record-fields'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../types'
import { eitherHeld, type HeldDrawnTabs } from './workspace-layout-frame-held-tabs'

const PAGE_OWNER_FIELDS = [
  'browserRuntimeEnvironmentId',
  'remoteBrowserPageId',
  'remoteBrowserPageClientHosted',
  'remoteBrowserPagePlacedHere'
] as const satisfies readonly (keyof BrowserPage)[]

type StreamedRow = { tab: Tab; environmentId: string }

/** By tab-bar and entity id. Store buckets are replaced, never edited, so each is read once. */
const streamedRowsByBucket = new WeakMap<readonly Tab[], ReadonlyMap<string, StreamedRow>>()

function streamedBrowserRows(bucket: readonly Tab[]): ReadonlyMap<string, StreamedRow> {
  const known = streamedRowsByBucket.get(bucket)
  if (known) {
    return known
  }
  const rows = new Map<string, StreamedRow>()
  for (const tab of bucket) {
    const host = tab.contentType === 'browser' ? parseExecutionHostId(tab.executionHostId) : null
    if (host?.kind === 'runtime') {
      const row = { tab, environmentId: host.environmentId }
      rows.set(tab.id, row).set(tab.entityId, row)
    }
  }
  streamedRowsByBucket.set(bucket, rows)
  return rows
}

/** The row `id` names when a live runtime other than the workspace's server publishes it. */
export function pairedDesktopBrowserTab(
  state: Pick<AppState, 'unifiedTabsByWorktree'> & RuntimeEnvironmentCatalogState,
  workspace: string,
  id: string,
  serverEnvironmentId: string
): Tab | null {
  const bucket = state.unifiedTabsByWorktree[workspace]
  const row = bucket && streamedBrowserRows(bucket).get(id)
  return row &&
    row.environmentId !== serverEnvironmentId &&
    isLiveEnvironment(state, row.environmentId)
    ? row.tab
    : null
}

/** Whether a server or another desktop runs the tab's pages: main keeps no notes of those. */
export function isBrowserTabRunElsewhere(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  workspace: string,
  tab: BrowserWorkspace
): boolean {
  return (
    tab.clientHost?.desktopOnly !== true &&
    streamedBrowserRows(state.unifiedTabsByWorktree[workspace] ?? []).has(tab.id)
  )
}

/** The workspace's browser tabs that another desktop runs, not its server or this desktop. */
export function pairedDesktopBrowserTabIds(
  state: AppState,
  workspace: string
): ReadonlySet<string> {
  const server = mirroredRuntimeEnvironmentIdForWorkspace(state, workspace)
  return new Set(
    (state.browserTabsByWorktree[workspace] ?? []).flatMap(({ id }) =>
      server && pairedDesktopBrowserTab(state, workspace, id, server) ? [id] : []
    )
  )
}

/** By browser tab: the pages of a tab `built` draws for its server but the store has from a paired
 *  desktop. They no longer name that desktop, or its copy would be streamed and closed instead. */
export function browserPagesServerTakesBack(
  state: Pick<AppState, 'unifiedTabsByWorktree'> & RuntimeEnvironmentCatalogState,
  built: Pick<AppState, 'browserPagesByWorkspace' | 'unifiedTabsByWorktree'>,
  keys: readonly string[]
): ReadonlyMap<string, BrowserPage[]> {
  const takenBack = new Map<string, BrowserPage[]>()
  for (const key of keys) {
    for (const [id, { environmentId }] of streamedBrowserRows(
      built.unifiedTabsByWorktree[key] ?? []
    )) {
      const pages = built.browserPagesByWorkspace[id]
      if (pages && pairedDesktopBrowserTab(state, key, id, environmentId)) {
        takenBack.set(
          id,
          pages.map((page) => omitStoredFields(page, PAGE_OWNER_FIELDS))
        )
      }
    }
  }
  return takenBack
}

/** What a server's frames keep as drawn: heldServerTabs, a terminal closed on a stopped host,
 *  and a paired desktop's until the server draws that tab itself or drops the workspace. */
export function serverFrameTabHolds(
  serverEnvironmentId: string,
  getState: () => AppState,
  frames: {
    serverTabId: (workspace: string, tabId: string) => string | null
    serverLayout: (workspace: string) => unknown
  }
): HeldDrawnTabs {
  const isHeld = (workspace: string, id: string): boolean => {
    const tab = pairedDesktopBrowserTab(getState(), workspace, id, serverEnvironmentId)
    return (
      tab !== null &&
      frames.serverLayout(workspace) !== undefined &&
      frames.serverTabId(workspace, tab.id) === null
    )
  }
  return eitherHeld(heldServerTabs(getState), {
    isTabHeld: (workspace, id) =>
      isHeld(workspace, id) ||
      isClosedTerminalAwaitingHost(getState(), serverEnvironmentId, workspace, id),
    isGroupLayoutHeld: () => false,
    keepsInMainGroups: isHeld
  })
}
