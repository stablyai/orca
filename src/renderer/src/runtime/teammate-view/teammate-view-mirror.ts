// Draws a viewed teammate's workspace from the host's watched stream, under their own key, through
// the paired mirror's projection. Watching sends only that read: it picks no tab, reports no focus
// and marks nothing seen, so neither their list nor this window's own changes by looking.
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { applyWebSessionTabsSnapshot } from '../web-session-tabs-sync/snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '../web-session-tabs-sync/snapshots/store-patch'
import { applyClientHostedBrowserRows } from '../browser/client-hosting/client-hosted-browser-row-state'
import { toRuntimeWorktreeSelector } from '../rpc/targets/runtime-worktree-selector'
import { toViewedFrame } from './teammate-view-frame'
import { endTeammateView } from './teammate-view-owner'
import { teammateViewOwner } from './teammate-view-owner-name'

type StreamEvent =
  | (RuntimeMobileSessionTabsResult & { type: 'snapshot' | 'updated' })
  | { type: 'end' }

const pageTabIdsByView = new Map<PersonWorkspaceKey, Map<string, string>>()
const terminalHandlesByView = new Map<PersonWorkspaceKey, Map<string, string>>()

/** The tab in their list a page row stands for. */
export function viewedPageTabId(key: PersonWorkspaceKey, browserPageId: string): string | null {
  return pageTabIdsByView.get(key)?.get(browserPageId) ?? null
}

/** The host terminal handle for a ready PTY in a viewed teammate workspace. */
export function viewedTerminalHandle(key: PersonWorkspaceKey, ptyId: string): string | null {
  return terminalHandlesByView.get(key)?.get(ptyId) ?? null
}

function drawViewFrame(key: PersonWorkspaceKey, snapshot: RuntimeMobileSessionTabsResult): void {
  const { frame, pageRows, pageTabIds, terminalHandlesByPtyId } = toViewedFrame(snapshot, key)
  pageTabIdsByView.set(key, pageTabIds)
  terminalHandlesByView.set(key, terminalHandlesByPtyId)
  const settle = applyWebSessionTabsStorePatch(
    (state, changedAgentPaneKeys) =>
      applyWebSessionTabsSnapshot(
        state,
        frame,
        teammateViewOwner(key),
        undefined,
        { terminalPtyMode: 'local' },
        changedAgentPaneKeys
      ),
    // No host mirror evidence: this list is watched, not this window's to settle.
    { frames: [] },
    undefined,
    false,
    [key]
  )
  settle()
  applyClientHostedBrowserRows({ worktreeId: key, rows: pageRows })
}

/** Leaves nothing of the view behind: an empty frame closes its tabs through the projection, and
 *  the sweep drops what the projection keeps per workspace. */
function erase(key: PersonWorkspaceKey, last: RuntimeMobileSessionTabsResult | null): void {
  pageTabIdsByView.delete(key)
  terminalHandlesByView.delete(key)
  applyClientHostedBrowserRows({ worktreeId: key, rows: [] })
  const state = useAppStore.getState()
  const viewKeys = new Set<string>([
    key,
    ...(state.unifiedTabsByWorktree[key] ?? []).flatMap((tab) => [tab.id, tab.entityId])
  ])
  if (last) {
    drawViewFrame(key, {
      worktree: key,
      publicationEpoch: last.publicationEpoch,
      snapshotVersion: last.snapshotVersion + 1,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: []
    })
  }
  forgetViewKeys(viewKeys)
}

/** The projection keeps a few per-workspace picks (layout, active group) and per-tab marks (a
 *  recently closed tab); a view's go, by its workspace key and its tabs' ids. */
function forgetViewKeys(keys: ReadonlySet<string>): void {
  useAppStore.setState((state) => {
    const patch: Record<string, unknown> = {}
    for (const [field, value] of Object.entries(state)) {
      if (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        !(value instanceof Map) &&
        Object.keys(value).some((name) => keys.has(name))
      ) {
        patch[field] = Object.fromEntries(Object.entries(value).filter(([name]) => !keys.has(name)))
      }
    }
    // So is a doc visit in it: the Home's doc history never names their workspace.
    if (state.workspaceDocHistory.some((entry) => keys.has(entry.docLocation.worktreeId))) {
      patch.workspaceDocHistory = state.workspaceDocHistory.filter(
        (entry) => !keys.has(entry.docLocation.worktreeId)
      )
    }
    // A tab picked in the view is gone with it: the Home's own pick stands again.
    if (state.activeTabId && keys.has(state.activeTabId)) {
      patch.activeTabId = state.activeWorktreeId
        ? (state.activeTabIdByWorktree[state.activeWorktreeId] ?? null)
        : null
    }
    return Object.keys(patch).length > 0 ? patch : state
  })
}

function startMirror(key: PersonWorkspaceKey): () => void {
  const ref = parsePersonWorkspaceKey(key)
  const home = homeOfPersonWorkspace(key)
  if (!ref || !home) {
    return () => {}
  }
  let stopped = false
  let last: RuntimeMobileSessionTabsResult | null = null
  let handle: { unsubscribe: () => void } | null = null
  const onResponse = (response: RuntimeRpcResponse<StreamEvent>): void => {
    if (stopped) {
      return
    }
    // Refused (no list for them here) or ended: restore the owner's workspace.
    if (!response.ok || response.result.type === 'end') {
      endTeammateView(key, 'list-gone')
      return
    }
    const { type: _type, ...snapshot } = response.result
    last = snapshot
    drawViewFrame(key, snapshot)
  }
  void window.api.runtime
    .subscribe(
      {
        method: 'session.tabs.subscribe',
        params: { worktree: toRuntimeWorktreeSelector(home), person: { accountId: ref.accountId } }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.subscribe streams StreamEvent results; the IPC bridge is untyped.
      onResponse as (response: RuntimeRpcResponse<unknown>) => void
    )
    .then(
      (next) => {
        if (stopped) {
          next.unsubscribe()
        } else {
          handle = next
        }
      },
      () => endTeammateView(key, 'list-gone')
    )
  return () => {
    stopped = true
    handle?.unsubscribe()
    erase(key, last)
  }
}

const running = new Map<PersonWorkspaceKey, () => void>()

/** One watched stream for the active teammate workspace, for as long as it stays active. */
export function useTeammateViewMirror(): void {
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  useEffect(() => {
    const wanted =
      activeWorktreeId && isPersonWorkspaceKey(activeWorktreeId) ? activeWorktreeId : null
    for (const [key, stop] of running) {
      if (key !== wanted) {
        running.delete(key)
        stop()
      }
    }
    if (wanted) {
      if (!running.has(wanted)) {
        running.set(wanted, startMirror(wanted))
      }
    } else if (useAppStore.getState().teammateViewReturnTarget !== null) {
      useAppStore.getState().setTeammateViewReturnTarget(null)
    }
  }, [activeWorktreeId])
  useEffect(
    () => () => {
      for (const stop of running.values()) {
        stop()
      }
      running.clear()
    },
    []
  )
}
