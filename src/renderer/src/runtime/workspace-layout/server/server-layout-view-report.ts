// Report each frame-drawn workspace’s shown group to server main so CLI/phone opens land in view; group IDs stay server-native. Fire-and-forget.

import { errorMessage } from '../../../../../shared/errors/error-message'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { changedActiveGroups } from '../../sync-runtime-graph/active-group-publication'
import {
  workspaceSelectionView,
  type SelectionIds,
  type SelectionState
} from '../../sync-runtime-graph/window-workspace-views'
import { serverTabIdOf } from './server-layout-frame-ids'
import type { ReportedWorkspaceView } from '../../../../../shared/workspace-layout/workspace-layout-reported-view'

export type ServerViewReport = {
  /** Sends the frame-drawn workspaces whose group changed since the last send, if any did.
   *  `fromFrames`: the server's own frames moved it, not the user, so it goes as a refresh. */
  update: (state: SelectionState, drawn: ReadonlySet<string>, fromFrames?: boolean) => void
  /** Forgets what was sent: a new stream may come with a connection the server knows nothing of.
   *  The next report of each workspace is a refresh, which never outranks another client's. A
   *  server that lacked the method stays skipped: it is the same server for this stream's life. */
  reset: () => void
}

function only(
  groups: Readonly<Record<string, string>>,
  drawn: ReadonlySet<string>
): Record<string, string> {
  return Object.fromEntries(Object.entries(groups).filter(([key]) => drawn.has(key)))
}

function partition<Value>(
  groups: Record<string, Value>,
  first: (key: string) => boolean
): [Record<string, Value>, Record<string, Value>] {
  const entries = Object.entries(groups)
  return [
    Object.fromEntries(entries.filter(([key]) => first(key))),
    Object.fromEntries(entries.filter(([key]) => !first(key)))
  ]
}

/** A desktop tab id under the server's id; null when the server's frames do not list it. */
export type ServerTabIdOf = (key: string, desktopTabId: string) => string | null

export function createServerViewReport(
  environmentId: string,
  serverTabId: ServerTabIdOf
): ServerViewReport {
  // The view names tabs as the frames drew them; the server knows them by its own ids.
  const serverIds = (key: string): SelectionIds => ({
    tab: (tabId) => serverTabId(key, tabId) ?? serverTabIdOf(tabId),
    terminal: serverTabIdOf
  })
  let sent: Record<string, string> = {}
  /** Each drawn workspace's view as last sent, as JSON. */
  let sentViews = new Map<string, string>()
  /** Workspaces reported since the last reset: a first report re-establishes, a later one is a change. */
  const reported = new Set<string>()
  // Store slices are replaced, never edited: unchanged inputs have nothing new to send.
  let seen: [...unknown[]] | null = null
  /** A switch-on server from before the method: it advertises layout intents without it. */
  let unsupported = false
  const send = (
    activeGroupByWorkspace: Record<string, string | null>,
    viewByWorkspace: Record<string, ReportedWorkspaceView>,
    refresh: boolean
  ): void => {
    if (
      unsupported ||
      (Object.keys(activeGroupByWorkspace).length === 0 &&
        Object.keys(viewByWorkspace).length === 0)
    ) {
      return
    }
    callRuntimeRpc({ kind: 'environment', environmentId }, 'layout.reportView', {
      activeGroupByWorkspace,
      ...(Object.keys(viewByWorkspace).length > 0 ? { viewByWorkspace } : {}),
      ...(refresh ? { refresh: true } : {})
    }).catch((error: unknown) => {
      if (unsupported) {
        return
      }
      if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
        unsupported = true
        console.warn(
          '[layout-owner] this server takes no view reports; files open in its saved view'
        )
        return
      }
      // Not resent: the next change or stream reports again, and the server keeps its saved view.
      console.warn('[layout-owner] a server did not take the view report:', errorMessage(error))
    })
  }
  return {
    update: (state, drawn, fromFrames = false) => {
      const inputs = [
        state.activeGroupIdByWorktree,
        state.groupsByWorktree,
        state.tabsByWorktree,
        state.terminalLayoutsByTabId,
        drawn
      ]
      if (seen?.every((input, at) => input === inputs[at])) {
        return
      }
      seen = inputs
      const current = only(state.activeGroupIdByWorktree, drawn)
      // A workspace that left the frames is not reported as showing none: its server keeps the last.
      const changed = changedActiveGroups(current, only(sent, drawn)) ?? {}
      sent = current
      const views: Record<string, ReportedWorkspaceView> = {}
      const nextViews = new Map<string, string>()
      for (const key of drawn) {
        const view = workspaceSelectionView(state, key, serverIds(key))
        const json = JSON.stringify(view)
        nextViews.set(key, json)
        if (sentViews.get(key) !== json) {
          views[key] = view
        }
      }
      sentViews = nextViews
      const keys = new Set([...Object.keys(changed), ...Object.keys(views)])
      if (keys.size === 0) {
        return
      }
      const isRefresh = (key: string): boolean => fromFrames || !reported.has(key)
      const [refreshed, live] = partition(changed, isRefresh)
      const [refreshedViews, liveViews] = partition(views, isRefresh)
      for (const key of keys) {
        reported.add(key)
      }
      send(refreshed, refreshedViews, true)
      send(live, liveViews, false)
    },
    reset: () => {
      sent = {}
      sentViews = new Map()
      seen = null
      reported.clear()
    }
  }
}

/** Calls back each time the shared control connection to `environmentId` comes up on a new socket:
 *  the server dropped the reports of the old one, while the layout stream may have stayed up. */
export function onServerControlConnected(environmentId: string, connected: () => void): () => void {
  let socket: string | null = null
  return (
    window.api?.runtimeEnvironments?.onSharedControlDiagnostics?.((event) => {
      if (event.environmentId !== environmentId || event.diagnostics.state !== 'ready') {
        return
      }
      const next = `${event.transportGeneration}:${event.diagnostics.lastConnectedAt}`
      if (next !== socket) {
        socket = next
        connected()
      }
    }) ?? (() => {})
  )
}
