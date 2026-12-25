// Report each frame-drawn workspace’s shown group to server main so CLI/phone opens land in view; group IDs stay server-native. Fire-and-forget.

import { errorMessage } from '../../../../../shared/errors/error-message'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../../../../shared/remote-runtime/paired-request-budget'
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
  /** Drops this window's view entry on a layout.remoteClient.v1 server when its stream closes. */
  close: () => void
}

function only(
  groups: Readonly<Record<string, string>>,
  drawn: ReadonlySet<string>
): Record<string, string> {
  const shown: Record<string, string> = {}
  for (const key of drawn) {
    const group = groups[key]
    if (group !== undefined) {
      shown[key] = group
    }
  }
  return shown
}

/** One workspace's view as last built, with the inputs it was built from. */
type CachedView = {
  inputs: unknown[]
  view: ReportedWorkspaceView
  json: string
}

type LayoutReportParams = {
  activeGroupByWorkspace: Record<string, string | null>
  viewByWorkspace?: Record<string, ReportedWorkspaceView>
  refresh?: true
  viewId?: string
  liveViewIds?: readonly string[]
}

const paramsByteLength = (params: LayoutReportParams): number =>
  new TextEncoder().encode(JSON.stringify(params)).byteLength

function layoutReportParams(
  activeGroupByWorkspace: Record<string, string | null>,
  viewByWorkspace: Record<string, ReportedWorkspaceView>,
  refresh: boolean,
  viewId: string | undefined,
  liveViewIds: readonly string[] | undefined
): LayoutReportParams {
  return {
    activeGroupByWorkspace,
    ...(Object.keys(viewByWorkspace).length > 0 ? { viewByWorkspace } : {}),
    ...(refresh ? { refresh: true } : {}),
    ...(viewId ? { viewId } : {}),
    ...(liveViewIds && liveViewIds.length > 0 ? { liveViewIds } : {})
  }
}

/** Split a report so each call stays under the host inbound JSON cap. Merge is by named workspace. */
function splitLayoutReport(
  activeGroupByWorkspace: Record<string, string | null>,
  viewByWorkspace: Record<string, ReportedWorkspaceView>,
  refresh: boolean,
  viewId: string | undefined,
  liveViewIds: readonly string[] | undefined
): LayoutReportParams[] {
  const full = layoutReportParams(
    activeGroupByWorkspace,
    viewByWorkspace,
    refresh,
    viewId,
    liveViewIds
  )
  if (paramsByteLength(full) <= PAIRED_REQUEST_PARAMS_MAX_BYTES) {
    return [full]
  }
  const keys = [
    ...new Set([...Object.keys(activeGroupByWorkspace), ...Object.keys(viewByWorkspace)])
  ]
  const batches: LayoutReportParams[] = []
  let currentActive: Record<string, string | null> = {}
  let currentViews: Record<string, ReportedWorkspaceView> = {}
  const flush = (): void => {
    if (Object.keys(currentActive).length === 0 && Object.keys(currentViews).length === 0) {
      return
    }
    const params = layoutReportParams(currentActive, currentViews, refresh, viewId, liveViewIds)
    // A single workspace can still exceed the cap; skip it so the paired socket is not closed.
    if (paramsByteLength(params) > PAIRED_REQUEST_PARAMS_MAX_BYTES) {
      console.warn('[layout-owner] a workspace view report exceeds the paired params budget')
      currentActive = {}
      currentViews = {}
      return
    }
    batches.push(params)
    currentActive = {}
    currentViews = {}
  }
  for (const key of keys) {
    const nextActive = { ...currentActive }
    const nextViews = { ...currentViews }
    if (Object.hasOwn(activeGroupByWorkspace, key)) {
      nextActive[key] = activeGroupByWorkspace[key]
    }
    if (Object.hasOwn(viewByWorkspace, key)) {
      nextViews[key] = viewByWorkspace[key]
    }
    const candidate = layoutReportParams(nextActive, nextViews, refresh, viewId, liveViewIds)
    if (
      (Object.keys(currentActive).length > 0 || Object.keys(currentViews).length > 0) &&
      paramsByteLength(candidate) > PAIRED_REQUEST_PARAMS_MAX_BYTES
    ) {
      flush()
      currentActive = Object.hasOwn(activeGroupByWorkspace, key)
        ? { [key]: activeGroupByWorkspace[key] }
        : {}
      currentViews = Object.hasOwn(viewByWorkspace, key) ? { [key]: viewByWorkspace[key] } : {}
    } else {
      currentActive = nextActive
      currentViews = nextViews
    }
  }
  flush()
  return batches
}

const sameInputs = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((input, index) => input === b[index])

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
  {
    serverTabId,
    serverLayout: serverLayoutOf = () => undefined,
    viewId,
    liveViewIds
  }: {
    serverTabId: ServerTabIdOf
    /** The server's layout of a workspace, whose ids the view takes: a new one rebuilds the view. */
    serverLayout?: (key: string) => unknown
    /** Window identity for layout.remoteClient.v1 servers sharing one control connection across windows. */
    viewId?: string
    /** Live desktop window viewIds attached to refresh reports so crashed windows are pruned on the server. */
    liveViewIds?: () => readonly string[]
  }
): ServerViewReport {
  // The view names tabs as the frames drew them; the server knows them by its own ids.
  const serverIds = (key: string): SelectionIds => ({
    tab: (tabId) => serverTabId(key, tabId) ?? serverTabIdOf(tabId),
    terminal: serverTabIdOf
  })
  let sent: Record<string, string> = {}
  /** Each drawn workspace's view as last sent, as JSON. */
  let sentViews = new Map<string, string>()
  /** Each drawn workspace's view, rebuilt only when one of its own inputs changed. */
  let views = new Map<string, CachedView>()
  let lastDrawn: ReadonlySet<string> | null = null
  const viewOf = (state: SelectionState, key: string): CachedView => {
    const tabs = state.tabsByWorktree[key]
    const inputs: unknown[] = [
      state.activeGroupIdByWorktree[key],
      state.groupsByWorktree[key],
      tabs,
      serverLayoutOf(key)
    ]
    for (const tab of tabs ?? []) {
      inputs.push(state.terminalLayoutsByTabId[tab.id])
    }
    const cached = views.get(key)
    if (cached && sameInputs(cached.inputs, inputs)) {
      return cached
    }
    const view = workspaceSelectionView(state, key, serverIds(key))
    return { inputs, view, json: JSON.stringify(view) }
  }
  /** Workspaces reported since the last reset: a first report re-establishes, a later one is a change. */
  const reported = new Set<string>()
  let everReported = false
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
    everReported = true
    const currentLiveViewIds = refresh && viewId && liveViewIds ? liveViewIds() : undefined
    for (const params of splitLayoutReport(
      activeGroupByWorkspace,
      viewByWorkspace,
      refresh,
      viewId,
      currentLiveViewIds
    )) {
      callRuntimeRpc({ kind: 'environment', environmentId }, 'layout.reportView', params).catch(
        (error: unknown) => {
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
        }
      )
    }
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
      const changedViews: Record<string, ReportedWorkspaceView> = {}
      // The same drawn set updates both maps in place; a new one drops the workspaces that left.
      const sameDrawn = drawn === lastDrawn
      lastDrawn = drawn
      const nextViews = sameDrawn ? sentViews : new Map<string, string>()
      const nextCache = sameDrawn ? views : new Map<string, CachedView>()
      for (const key of drawn) {
        const built = viewOf(state, key)
        nextCache.set(key, built)
        if (sentViews.get(key) !== built.json) {
          changedViews[key] = built.view
        }
        nextViews.set(key, built.json)
      }
      sentViews = nextViews
      views = nextCache
      const keys = new Set([...Object.keys(changed), ...Object.keys(changedViews)])
      if (keys.size === 0) {
        return
      }
      const isRefresh = (key: string): boolean => fromFrames || !reported.has(key)
      const [refreshed, live] = partition(changed, isRefresh)
      const [refreshedViews, liveViews] = partition(changedViews, isRefresh)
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
    },
    close: () => {
      if (!viewId || unsupported || !everReported) {
        return
      }
      everReported = false
      callRuntimeRpc({ kind: 'environment', environmentId }, 'layout.reportView', {
        activeGroupByWorkspace: {},
        viewId,
        closed: true
      }).catch(() => {})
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
