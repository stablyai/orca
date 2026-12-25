// A paired desktop's own browser tab, streamed beside the tabs of another server's workspace. That
// server's frames never list it as a tab to draw, so they must not drop it either (#77165).

import {
  isLiveEnvironment,
  type RuntimeEnvironmentCatalogState
} from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../types'
import { DESKTOP_CREATED_SERVER_TAB_HOLDS } from './desktop-created-server-tabs'
import { eitherHeld, type HeldDrawnTabs } from './workspace-layout-frame-held-tabs'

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

/** What a server's frames keep as drawn: this desktop's created tabs, and a paired desktop's until
 *  the server draws that tab itself or drops the workspace. */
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
  return eitherHeld(DESKTOP_CREATED_SERVER_TAB_HOLDS, {
    isTabHeld: isHeld,
    isGroupLayoutHeld: () => false,
    keepsInMainGroups: isHeld
  })
}
