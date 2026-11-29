// Capable paired main draws workspace layout from frames, with exactly one writer at a time (H5). Gate mirror on snapshot; stream loss returns ownership with a fresh snapshot. session.tabs still supplies handles/status. Hand desktop-only editors over before gating.

import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_EMPTY_GROUPS_CAPABILITY,
  LAYOUT_REOPEN_HELD_PANES_CAPABILITY
} from '../../../../../shared/workspace-layout/published-layout/layout-intents-capability'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '../../hosts/connections/runtime-host-connection-state'
import { createServerLayoutFrameTranslator } from './server-layout-frame-ids'
import { routingInputs, sameValues } from './server-layout-frame-routing-inputs'
import {
  runtimeStatusSubscriptionsFor,
  subscribeStoreWithStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  DESKTOP_CREATED_SERVER_TAB_HOLDS,
  forgetPublishedServerTabs,
  pruneDesktopCreatedServerTabs
} from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import { serverHeldPanes, showServerLayoutHeldPanes } from './server-held-panes'
import { createServerViewReport, onServerControlConnected } from './server-layout-view-report'
import { openWorkspaceLayoutFrameSync } from '../frames/workspace-layout-frame-sync'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { createServerEditorHandover } from './server-layout-editor-handover'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import {
  isFrameDrawnServerWorkspace,
  setFrameDrawnServerWorkspaces
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  mirroredTerminalHandle,
  onMirroredTerminalHandlesChanged
} from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-handle-index'
import { resyncMirroredServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces'

type FramesStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
  subscribe: (listener: (state: AppState, previous: AppState) => void) => () => void
}

type ServerFrames = {
  /** Hands the server's workspaces back to the mirror unless a replacement stream takes them. */
  close: (handBack: boolean) => void
  /** The workspaces the mirror leaves to this stream now. */
  gated: () => ReadonlySet<string>
}

/** Every workspace this window mirrors from this server, visited or not: its frames are the only source of its tabs. */
function serverDraws(environmentId: string): (state: AppState) => (key: string) => boolean {
  return (state) => (key) => mirroredRuntimeEnvironmentIdForWorkspace(state, key) === environmentId
}

function openServerFrames(
  store: FramesStore,
  environmentId: string,
  /** A replaced stream's workspaces: this one hands them back if it never takes them over. */
  inherited: ReadonlySet<string>
): ServerFrames {
  const translator = createServerLayoutFrameTranslator(
    environmentId,
    (worktreeId) => (hostTabId, leafId) =>
      mirroredTerminalHandle(environmentId, worktreeId, hostTabId, leafId)
  )
  const owns = (key: string): boolean =>
    mirroredRuntimeEnvironmentIdForWorkspace(store.getState(), key) === environmentId
  let gated = inherited
  /** From the stream's snapshot until it stops: only then do its frames draw. */
  let live = false
  /** Gates `keys`; a workspace leaving the gate that is still this server's returns to the mirror.
   *  `serverRemoved`: a live stream's frame took unlisted ones away, so they have nothing to return. */
  const gate = (keys: ReadonlySet<string>, serverRemoved = false): void => {
    const listed = serverRemoved ? new Set(translator.keys()) : null
    const returned = [...gated].filter((k) => !keys.has(k) && owns(k) && (!listed || listed.has(k)))
    gated = keys
    setFrameDrawnServerWorkspaces(environmentId, keys)
    for (const key of returned) {
      // The frame tree stays until the fresh snapshot replaces it: never an empty tree between.
      resyncMirroredServerWorkspace(environmentId, key).catch((error: unknown) => {
        console.warn('[layout-owner] a server workspace could not return to the mirror:', error)
      })
    }
  }
  const startHandover = () =>
    createServerEditorHandover({
      environmentId,
      getState: () => store.getState(),
      serverLayout: (key) => translator.serverLayout(key),
      onAnswered: () => admitNew()
    })
  /** Per connection: a workspace a refusal kept on the mirror tries again on the next one. */
  let handover = startHandover()
  /** Gates the workspaces the stream holds that are this server's; returns the ones newly gated. */
  const regate = (serverRemoved = false): string[] => {
    const keys = new Set(
      translator.keys().filter((key) => owns(key) && (gated.has(key) || handover.admits(key)))
    )
    const added = [...keys].filter((key) => !gated.has(key))
    if (added.length > 0 || keys.size !== gated.size) {
      gate(keys, serverRemoved)
    }
    return added
  }
  /** The banner shows the held panes of the workspaces these frames draw, when the server can reopen them. */
  const serverCapabilities = (): readonly string[] =>
    lastVerifiedRuntimeStatus(
      runtimeStatusSubscriptionsFor(store).readStatuses().get(environmentId)
    )?.capabilities ?? []
  const showHeld = (): void => {
    const reopens = serverCapabilities().includes(LAYOUT_REOPEN_HELD_PANES_CAPABILITY)
    showServerLayoutHeldPanes(
      environmentId,
      live && reopens
        ? serverHeldPanes([...gated].flatMap((key) => translator.serverLayout(key) ?? []))
        : []
    )
  }
  // Bound once the sync exists: a stream refused while opening hands back before then.
  let releaseShown = (): void => {}
  const handBack = (): void => {
    live = false
    handover.close()
    handover = startHandover()
    gate(new Set())
    releaseShown()
    showHeld()
  }
  const draws = serverDraws(environmentId)
  const viewReport = createServerViewReport(
    environmentId,
    (key, desktopTabId) => translator.serverTabId(key, desktopTabId),
    (key) => translator.serverLayout(key)
  )
  /** The server may hold none of this window's reports: a new stream or control socket. */
  const reportCurrent = (): void => {
    if (live) {
      viewReport.update(store.getState(), gated)
    }
  }
  const reportAgain = (): void => {
    viewReport.reset()
    reportCurrent()
  }
  const stopControlWatch = onServerControlConnected(environmentId, reportAgain)
  /** True while the sync writes a frame: a group it moves is the server's doing, not the user's. */
  let applyingFrames = false
  const frameStore: FramesStore = {
    getState: () => store.getState(),
    subscribe: (listener) => store.subscribe(listener),
    setState: (patch) => {
      const previous = applyingFrames
      applyingFrames = true
      try {
        store.setState(patch)
      } finally {
        applyingFrames = previous
      }
    }
  }

  const sync = openWorkspaceLayoutFrameSync(frameStore, {
    target: { kind: 'environment', environmentId },
    owns: () => owns,
    // Only gated workspaces: a handed-back one is the mirror's, whatever the frozen frames still hold.
    draws: (state) => {
      const ours = draws(state)
      return (key) => gated.has(key) && ours(key)
    },
    heldTabs: DESKTOP_CREATED_SERVER_TAB_HOLDS,
    translate: (frame) => {
      const translated = translator.translate(frame)
      // A tab this desktop created that the server now lists is the server's from here on.
      for (const key of translator.keys()) {
        const layout = translator.serverLayout(key)
        forgetPublishedServerTabs(
          key,
          (layout?.tabs ?? []).flatMap((tab) => [tab.id, tab.entityId])
        )
      }
      // Before the frame shows: the mirror must not write a workspace the frames now draw. Read
      // `live` first: a replacement stream's first snapshot may omit an inherited workspace, which
      // returns to the mirror.
      regate(live)
      live ||= frame.type === 'snapshot'
      if (frame.type === 'snapshot') {
        viewReport.reset()
        // Two microtasks outlive queued flush; an unchanged snapshot otherwise never resends the view.
        queueMicrotask(() => queueMicrotask(reportCurrent))
      }
      showHeld()
      return translated
    },
    onStatus: (status) => {
      if (status.state === 'lost' || status.state === 'refused') {
        handBack()
      }
    }
  })
  /** Gates, then draws, workspaces that may gate only now. */
  function admitNew(): void {
    const added = live ? regate() : []
    showHeld()
    if (added.length > 0) {
      // The mirror may have drawn them meanwhile.
      sync.redraw(added)
    }
  }
  // Late pairing can establish ownership after snapshot; gate then redraw when routing arrives.
  let routing: unknown[] = []
  const stopRouting = subscribeStoreWithStatuses(store, (state, _previous, statuses) => {
    if (live) {
      viewReport.update(state, gated, applyingFrames)
    }
    // A workspace a route-less restored file holds asks again when that file closes or moves.
    const next = [
      ...routingInputs(state, statuses),
      handover.waitsOnFiles() ? state.openFiles : null
    ]
    if (sameValues(next, routing)) {
      return
    }
    routing = next
    admitNew()
  })
  const stopHandles = onMirroredTerminalHandlesChanged((environment, worktreeId) => {
    const frame = environment === environmentId ? translator.rebind(worktreeId) : null
    if (frame) {
      sync.receive(frame)
    }
  })
  // Layout intents for a workspace these frames draw go to this server's main (H5c).
  const stopRoutes = provideServerLayoutApplyRoutes(environmentId, (worktreeId) =>
    live && gated.has(worktreeId)
      ? {
          environmentId,
          serverTabId: (desktopTabId) => translator.serverTabId(worktreeId, desktopTabId),
          desktopTabId: (serverTabId) => translator.desktopTabId(worktreeId, serverTabId),
          redraw: () => sync.redraw([worktreeId]),
          holdsEmptyGroups: serverCapabilities().includes(LAYOUT_EMPTY_GROUPS_CAPABILITY)
        }
      : null
  )
  releaseShown = sync.release
  sync.start()
  return {
    gated: () => gated,
    close: (returnWorkspaces) => {
      handover.close()
      stopRoutes()
      stopRouting()
      stopHandles()
      stopControlWatch()
      sync.close()
      if (returnWorkspaces) {
        handBack()
      } else {
        showServerLayoutHeldPanes(environmentId, [])
      }
      // handBack started a fresh one, which a closed stream never uses.
      handover.close()
    }
  }
}

/** Opens one stream per reachable server advertising the capability; reopens on a new runtime or
 *  pairing, and closes when the server is removed or stops advertising it. */
export function installServerLayoutFrames(store: FramesStore): () => void {
  // Before any frame: a held tab the restored session no longer has must not come back.
  pruneDesktopCreatedServerTabs(store.getState())
  const open = new Map<string, { identity: string; frames: ServerFrames }>()
  let inputs: unknown[] = []
  const reconcile = (state: AppState, statuses: RuntimeStatuses): void => {
    const next = [state.runtimeEnvironments, statuses]
    if (sameValues(next, inputs)) {
      return
    }
    inputs = next
    const wanted = new Map<string, string>()
    for (const environment of state.runtimeEnvironments) {
      const entry = statuses.get(environment.id)
      const status = lastVerifiedRuntimeStatus(entry)
      // Why every paired server, not the focused one: each draws only the workspaces it owns.
      if (
        status?.capabilities?.includes(LAYOUT_INTENTS_RUNTIME_CAPABILITY) &&
        !isDisconnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))
      ) {
        wanted.set(
          environment.id,
          `${status.runtimeId}|${environment.pairingRevision ?? environment.createdAt}|${entry?.connectionGeneration ?? 0}`
        )
      }
    }
    const replaced = new Map<string, ReadonlySet<string>>()
    for (const [environmentId, entry] of open) {
      if (wanted.get(environmentId) !== entry.identity) {
        open.delete(environmentId)
        // A replacement stream's snapshot takes the workspaces over; anything else returns them.
        const replacing = wanted.has(environmentId)
        entry.frames.close(!replacing)
        if (replacing) {
          replaced.set(environmentId, entry.frames.gated())
        }
      }
    }
    for (const [environmentId, identity] of wanted) {
      if (!open.has(environmentId)) {
        const frames = openServerFrames(
          store,
          environmentId,
          replaced.get(environmentId) ?? new Set()
        )
        open.set(environmentId, { identity, frames })
      }
    }
  }
  reconcile(store.getState(), runtimeStatusSubscriptionsFor(store).readStatuses())
  const stop = subscribeStoreWithStatuses(store, (state, _previous, statuses) =>
    reconcile(state, statuses)
  )
  return () => {
    stop()
    for (const { frames } of open.values()) {
      frames.close(true)
    }
    open.clear()
  }
}

let installed: (() => void) | null = null

/** After restore: each capable paired server's workspaces draw from its stream from now on. */
export function showServerLayoutFrames(): void {
  // Kept for the document's life: a re-run boot reuses the streams already open.
  installed ??= installServerLayoutFrames(useAppStore)
  if (import.meta.env.MODE === 'e2e') {
    window.__isFrameDrawnServerWorkspaceE2E = isFrameDrawnServerWorkspace
  }
}
