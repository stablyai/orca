// Capable paired main draws workspace layout from frames, with exactly one writer at a time.
// layout.remoteClient.v1 servers fan out from desktop main's single upstream stream, consume terminalHandle directly,
// scope layout.reportView by windowKey, and keep cached layouts read-only across transient disconnects without handBack().

import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { LAYOUT_REOPEN_HELD_PANES_CAPABILITY } from '#shared/workspace-layout/published-layout/layout-intents-capability'
import { followServerHandles } from './server-handle-wait'
import { createServerLayoutFrameTranslator } from './server-layout-frame-ids'
import { createFrameFilter, routingInputs, sameValues } from './server-layout-frame-routing-inputs'
import {
  createPairedServerViewReport,
  createServerLayoutApplyRoute,
  createServerStreamReconciler,
  pairedDeviceIdOf,
  resyncReturnedServerWorkspaces,
  syncPureClientMirrorGate,
  watchPairedServerOwnershipChanges,
  type ServerLayoutStreamHandle
} from './server-layout-stream-policy'
import {
  runtimeStatusSubscriptionsFor,
  subscribeStoreWithStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  forgetPublishedServerTabs,
  pruneDesktopCreatedServerTabs
} from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import { serverFrameTabHolds } from '@/store/workspace-layout/frames/paired-desktop-browser-tabs'
import { serverHeldPanes, showServerLayoutHeldPanes } from './server-held-panes'
import { onServerControlConnected } from './server-layout-view-report'
import { openWorkspaceLayoutFrameSync } from '../frames/workspace-layout-frame-sync'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { trackAwaitedServerFrames } from './awaited-server-frames'
import { createPureClientFreezeController } from './pure-client-freeze-controller'
import {
  createServerEditorHandover,
  type ServerEditorHandover
} from './server-layout-editor-handover'
import { forgetTextsHadOf } from './stored-texts-known-here'
import { createServerFramesStore, type FramesStore } from './server-frames-store'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { createMovedChatRebinder, keptChatIds } from './server-layout-moved-chats'
import { createOrphanedDesktopOnlyTabPruner } from './prune-orphaned-desktop-only-tabs'
import {
  isFrameDrawnServerWorkspace,
  setFrameDrawnServerWorkspaces
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { isClientHostedBrowserPageHandle } from '@/store/slices/browser/hosts/browser-host-state'
import { readBrowserPageHandlesEnvRevision } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import {
  acceptReplayedWebSessionTabsSnapshot,
  latestSessionTabsSnapshotByWorktree,
  sessionTabsFreshnessKey
} from '../../web-session-tabs-sync/state'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'

const needsClientHostedPlacementRefresh = (s: AppState, e: string, w: string, skip?: string) => {
  const rows: [string, boolean][] = []
  for (const t of s.browserTabsByWorktree[w] ?? []) {
    for (const p of t.clientHost?.desktopOnly ? [] : (s.browserPagesByWorkspace[t.id] ?? [])) {
      const c = Boolean(t.clientHost || p.remoteBrowserPageClientHosted)
      void (p.browserRuntimeEnvironmentId !== null && rows.push([p.id, c]))
    }
  }
  const pages = rows.map(([id, c]) => `${id}:${c ? 1 : 0}`).join('\0')
  const miss = ([id, c]: [string, boolean]) => {
    const h = s.remoteBrowserPageHandlesByPageId[id]
    const ok = (!h || h.environmentId === e) && (c || (h && isClientHostedBrowserPageHandle(h)))
    return ok && (!h?.placement || h.restoredFromSession === true) ? [id] : []
  }
  return skip === pages ? null : ([rows.flatMap(miss).sort().join('\0'), pages] as const)
}

/** Every workspace this window mirrors from this server, visited or not: its frames are the only source of its tabs. */
function serverDraws(environmentId: string): (state: AppState) => (key: string) => boolean {
  return (state) => (key) => mirroredRuntimeEnvironmentIdForWorkspace(state, key) === environmentId
}

type ServerStreams = {
  peers: Map<string, { handover: ServerEditorHandover; retry: () => void }>
  refused: Set<string>
  parked: Map<string, AppState['unifiedTabsByWorktree'][string]>
}

function openServerFrames(
  store: FramesStore,
  environmentId: string,
  /** A replaced stream's workspaces: this one hands them back if it never takes them over. */
  inherited: ReadonlySet<string>,
  onRefused: () => void,
  { peers, refused, parked }: ServerStreams
): ServerLayoutStreamHandle {
  const translator = createServerLayoutFrameTranslator(environmentId, Date.now, () =>
    keptChatIds(store.getState())
  )
  const draws = serverDraws(environmentId)
  const owns = (key: string): boolean => draws(store.getState())(key)
  /** The mirror stays out of these: what the frames draw, and held ones whose hand-over is unanswered. */
  let held = inherited
  /** The held ones the frames do not draw. */
  let undrawn = [...inherited]
  /** What the frames draw. Empty until the first snapshot: tabs opened since are handed over first. */
  let gated: ReadonlySet<string> = new Set()
  /** From the stream's snapshot until it stops: only then do its frames draw. */
  let live = false
  const orphanPruner = createOrphanedDesktopOnlyTabPruner({
    environmentId,
    getState: () => store.getState(),
    isGated: (key) => gated.has(key),
    serverLayout: (key) => translator.serverLayout(key)
  })
  const pureFreeze = createPureClientFreezeController(environmentId, () => store.getState())
  /** Gates `keys`; a workspace leaving the gate that is still this server's returns to the mirror.
   *  `serverRemoved`: a live stream's frame took unlisted ones away, so they have nothing to return. */
  const gate = (keys: ReadonlySet<string>, serverRemoved = false, releasePure = false): void => {
    undrawn = [...held].filter((k) => !keys.has(k) && handover.isWaiting(k))
    const nextHeld = undrawn.length > 0 ? new Set([...keys, ...undrawn]) : keys
    const listed = serverRemoved ? new Set(translator.keys()) : null
    const returned = [...held].filter(
      (k) => !nextHeld.has(k) && owns(k) && (!listed || listed.has(k))
    )
    gated = keys
    held = nextHeld
    setFrameDrawnServerWorkspaces(environmentId, held)
    syncPureClientMirrorGate(environmentId, !releasePure && (live || serverRemoved))
    resyncReturnedServerWorkspaces(environmentId, returned)
  }
  // A peer may be waiting for our snapshot or for us to acknowledge its outgoing tabs.
  const retryPeers = (): void => {
    for (const peer of peers.values()) {
      if (peer.handover !== handover && peer.handover.waitsOnFiles()) {
        peer.retry()
      }
    }
  }
  const startHandover = () =>
    createServerEditorHandover({
      environmentId,
      getState: () => store.getState(),
      pairedDeviceId: () => pairedDeviceIdOf(store, environmentId),
      serverLayout: (key) => translator.serverLayout(key),
      keepEditors: (host, key) => {
        if (!refused.has(host)) {
          return peers.get(host)?.handover.admits(key, 'owned-editors') ?? false
        }
        // A refused stream cannot take its tabs. Keep their buffers here while another host draws.
        const state = store.getState()
        const files = openFileIndex(state.openFiles)
        const tabs = (state.unifiedTabsByWorktree[key] ?? []).filter(
          (tab) =>
            isEditorTabContentType(tab.contentType) &&
            files.get(tab.entityId)?.runtimeEnvironmentId === host
        )
        for (const [id, views] of Map.groupBy(tabs, (tab) => tab.entityId)) {
          parked.set(id, views)
        }
        return true
      },
      onAnswered: () => {
        admitNew()
        retryPeers()
      }
    })
  const awaited = trackAwaitedServerFrames(
    environmentId,
    (key) =>
      translator.serverLayout(key) !== undefined && owns(key) && !handover.keepsOnMirror(key),
    (key) => (translator.serverLayout(key)?.tabs.length ?? 0) > 0
  )
  /** Per connection: a workspace a refusal kept on the mirror tries again on the next one. */
  let handover = startHandover()
  let selectForFrame: ReturnType<typeof createFrameFilter> | undefined
  /** Gates the workspaces the stream holds that are this server's; returns the ones newly gated. */
  const regate = (serverRemoved = false, listed = translator.keys()): string[] => {
    selectForFrame ??= createFrameFilter(
      () => store.getState(),
      () => gated,
      owns,
      (key) => handover.admits(key)
    )
    const { keys, added } = selectForFrame(listed, serverRemoved)
    const released = undrawn.some((key) => !handover.isWaiting(key))
    if (added.length > 0 || keys.size !== gated.size || released) {
      gate(keys, serverRemoved)
    } else if (live || serverRemoved) {
      syncPureClientMirrorGate(environmentId, true)
    }
    pureFreeze.settle(live, handover.hasPending())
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
      live && reopens ? serverHeldPanes(gated, translator.serverLayout) : []
    )
  }
  // Bound once the sync exists: a stream refused while opening hands back before then.
  let releaseShown = (): void => {}
  let replayed = new Map<
    string,
    { sig: string; pages: string; rev: number; dirty: boolean; done: boolean; queued: boolean }
  >()
  const checkedRev = new Map<string, number>()
  const handBack = (notifyMainUnfreeze = false): void => {
    live = false
    peers.delete(environmentId)
    selectForFrame = undefined
    void ((replayed = new Map()), checkedRev.clear())
    pureFreeze.unfreeze(notifyMainUnfreeze)
    handover.close()
    handover = startHandover()
    gate(new Set(), false, true)
    releaseShown()
    showHeld()
  }
  const viewReport = createPairedServerViewReport(environmentId, translator)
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
  const frameStore = createServerFramesStore(store, environmentId, () => gated)

  const handleWaitTimer = followServerHandles(translator, (frame) => sync.receive(frame))
  const sync = openWorkspaceLayoutFrameSync(frameStore, {
    target: { kind: 'local' },
    positionKey: environmentId,
    subscribeParams: { environmentId },
    owns: () => owns,
    // Only gated workspaces: a handed-back one is the mirror's, whatever the frozen frames still hold.
    draws: (state) => {
      const ours = draws(state)
      return (key) => gated.has(key) && ours(key)
    },
    heldTabs: {
      ...serverFrameTabHolds(environmentId, store.getState, translator),
      parkedEditors: parked
    },
    translate: (frame) => {
      const translated = translator.translate(frame)
      if (translated.type === 'snapshot') {
        const liveKeys = new Set(translated.workspaces.map((ws) => ws.key))
        replayed.forEach((e, k) => (liveKeys.has(k) ? (e.dirty = true) : replayed.delete(k)))
        checkedRev.clear()
      } else {
        const t = translated
        const ws = t.type === 'records' ? t.workspaces : [{ key: t.key, change: t.type }]
        for (const c of ws) {
          const e = c.change === 'removed' ? (replayed.delete(c.key), null) : replayed.get(c.key)
          const hit = c.change !== 'records' || Boolean(c.tabs || c.browserTabs)
          void (hit && (e && (e.dirty = true), checkedRev.delete(c.key)))
        }
      }
      // A tab this desktop created that the server now lists is the server's from here on.
      const listed = translator.keys()
      forgetPublishedServerTabs(listed, (key) => translator.serverLayout(key)?.tabs)
      // Before the frame shows: the mirror must not write a workspace the frames now draw. Read
      // `live` first: a replacement stream's first snapshot may omit an inherited workspace, which
      // returns to the mirror.
      const wasLive = live
      live ||= frame.type === 'snapshot'
      if (!wasLive && live) {
        peers.set(environmentId, { handover, retry: admitNew })
      }
      // A shared workspace can first appear after the opening snapshot.
      if (
        peers.size > 1 &&
        (frame.type === 'snapshot' ||
          frame.type === 'workspace' ||
          (frame.type === 'records' && frame.workspaces.some((entry) => entry.change === 'layout')))
      ) {
        queueMicrotask(retryPeers)
      }
      regate(wasLive, listed)
      orphanPruner.onFrame(frame)
      if (frame.type === 'snapshot') {
        viewReport.reset()
        // Two microtasks outlive queued flush; an unchanged snapshot otherwise never resends the view.
        queueMicrotask(() => queueMicrotask(reportCurrent))
      }
      showHeld()
      handleWaitTimer.schedule()
      return translated
    },
    onFlushed: (keys) => {
      pureFreeze.onFrameDrawn(keys)
      orphanPruner.prune(keys)
      translator.markHydrated(keys)
      awaited.noteDrawn(keys)
      const opts = { background: true, errorMode: 'throw' as const }
      const check = (key: string): void => {
        const [s, rev] = [store.getState(), readBrowserPageHandlesEnvRevision(environmentId)]
        const fKey = sessionTabsFreshnessKey(environmentId, key)
        if (checkedRev.get(key) === rev || !latestSessionTabsSnapshotByWorktree.has(fKey)) {
          return
        }
        const [p, active] = (checkedRev.set(key, rev), [replayed.get(key), replayed])
        const skip = p?.rev === rev ? p.pages : undefined
        const res = needsClientHostedPlacementRefresh(s, environmentId, key, skip)
        const [sig, pages] = res ?? ['', '']
        if (!res || !sig || (p && (!p.done || p.sig === sig))) {
          if (res && p && !p.done) {
            void (sig ? (p.queued ||= p.sig !== sig) : ((p.sig = ''), (p.queued = false)))
          } else if (res) {
            void (p && sig ? ((p.rev = rev), (p.pages = pages)) : replayed.delete(key))
          }
          return
        }
        const entry = { sig, pages, rev, dirty: false, done: false, queued: false }
        void (active.set(key, entry), acceptReplayedWebSessionTabsSnapshot(environmentId, key))
        const settle = (ok: boolean): void => {
          if (replayed === active && active.get(key) === entry) {
            const run = () => (checkedRev.delete(key), entry.queued && check(key))
            void (ok
              ? ((entry.done = true), entry.queued ? run() : !entry.sig && active.delete(key))
              : (active.delete(key), (entry.dirty || entry.queued) && run()))
          }
        }
        const req = Promise.resolve(refreshWebRuntimeSessionTabsSnapshot(environmentId, key, opts))
        void req.then(settle.bind(null, true), settle.bind(null, false))
      }
      keys.forEach(check)
    },
    arrivingFiles: translator.arrivingFiles,
    onStatus: (status) => {
      // Pure-client servers never handBack() on transient disconnects; only refusal or downgrade/removal exits.
      if (status.state === 'refused') {
        handBack(true)
        refused.add(environmentId)
        onRefused()
        retryPeers()
        awaited.noteRefused()
      }
    }
  })
  /** Gates, then draws, workspaces that may gate only now. */
  function admitNew(): void {
    const added = live ? regate() : []
    showHeld()
    if (added.length > 0) {
      added.forEach((key) => checkedRev.delete(key))
      // The mirror may have drawn them meanwhile.
      sync.redraw(added)
    }
    awaited.noteAnswered()
  }
  // Late pairing can establish ownership after snapshot; gate then redraw when routing arrives.
  let routing: unknown[] = []
  const rebindMovedChats = createMovedChatRebinder(translator, store.getState().wslMovedProjects)
  const stopRouting = subscribeStoreWithStatuses(store, (state, _previous, statuses) => {
    if (live) {
      viewReport.update(state, gated, frameStore.isApplying())
      pureFreeze.onStoreChange(state, live)
    }
    // A file waiting on its owner may close or move.
    const next = [
      ...routingInputs(state, statuses),
      handover.waitsOnFiles() ? state.openFiles : null,
      handover.waitsOnBrowserTabs() ? state.unifiedTabsByWorktree : null
    ]
    if (sameValues(next, routing)) {
      return
    }
    routing = next
    admitNew()
    rebindMovedChats(state.wslMovedProjects, sync.receive)
  })
  const stopOwnershipWatch = watchPairedServerOwnershipChanges(environmentId, () => {
    admitNew()
    reportCurrent()
  })
  // Layout intents for a workspace these frames draw go to this server's main.
  const stopRoutes = provideServerLayoutApplyRoutes(environmentId, (worktreeId) =>
    live && gated.has(worktreeId)
      ? createServerLayoutApplyRoute({
          environmentId,
          worktreeId,
          translator,
          redraw: () => sync.redraw([worktreeId]),
          capabilities: serverCapabilities()
        })
      : null
  )
  releaseShown = sync.release
  sync.start()
  return {
    close: (returnWorkspaces) => {
      peers.delete(environmentId)
      refused.delete(environmentId)
      orphanPruner.close()
      handleWaitTimer.stop()
      pureFreeze.close(returnWorkspaces)
      handover.close()
      stopRoutes()
      awaited.close()
      stopOwnershipWatch()
      stopRouting()
      stopControlWatch()
      viewReport.close()
      sync.close()
      void ((replayed = new Map()), checkedRev.clear())
      selectForFrame = undefined
      if (returnWorkspaces) {
        pureFreeze.unfreeze(false)
      }
      showServerLayoutHeldPanes(environmentId, [])
      return held
    }
  }
}

/** Opens one stream per reachable server advertising the capability; reopens on a new runtime or
 *  pairing, and closes when the server is removed or stops advertising it. */
export function installServerLayoutFrames(store: FramesStore): () => void {
  // Paired web has no desktop main to fan out layout.subscribe({ environmentId }) from.
  if (isWebClientLocation()) {
    return () => {}
  }
  // Before any frame: a held tab the restored session no longer has must not come back.
  pruneDesktopCreatedServerTabs(store.getState())
  const servers: ServerStreams = { peers: new Map(), refused: new Set(), parked: new Map() }
  const streams = createServerStreamReconciler(
    () => runtimeStatusSubscriptionsFor(store).readStatuses(),
    (environmentId, inherited, onRefused) =>
      openServerFrames(store, environmentId, inherited, onRefused, servers),
    (environmentId, held) => {
      setFrameDrawnServerWorkspaces(environmentId, new Set())
      syncPureClientMirrorGate(environmentId, false)
      const returned = [...held].filter(serverDraws(environmentId)(store.getState()))
      resyncReturnedServerWorkspaces(environmentId, returned)
    }
  )
  let inputs: unknown[] = []
  let removedIds: AppState['removedRuntimeEnvironmentIds'] | undefined
  const reconcile = (state: AppState, statuses: RuntimeStatuses): void => {
    const next = [state.runtimeEnvironments, statuses]
    if (sameValues(next, inputs)) {
      return
    }
    inputs = next
    streams.reconcile(state.runtimeEnvironments, statuses)
    // After the reconcile: closing a removed server's stream notes its texts.
    if (state.removedRuntimeEnvironmentIds !== removedIds) {
      removedIds = state.removedRuntimeEnvironmentIds
      removedIds.forEach(forgetTextsHadOf)
    }
  }
  reconcile(store.getState(), runtimeStatusSubscriptionsFor(store).readStatuses())
  const stop = subscribeStoreWithStatuses(store, (state, previous, statuses, previousStatuses) => {
    reconcile(state, statuses)
    if (
      servers.parked.size === 0 ||
      (state.openFiles === previous.openFiles &&
        state.removedRuntimeEnvironmentIds === previous.removedRuntimeEnvironmentIds &&
        sameValues(routingInputs(state, statuses), routingInputs(previous, previousStatuses)))
    ) {
      return
    }
    const files = openFileIndex(state.openFiles)
    for (const [id, tabs] of servers.parked) {
      const host = files.get(id)?.runtimeEnvironmentId
      const key = tabs[0]!.worktreeId
      if (!host || state.removedRuntimeEnvironmentIds.has(host)) {
        servers.parked.delete(id)
      } else if (mirroredRuntimeEnvironmentIdForWorkspace(state, key) === host) {
        servers.parked.delete(id)
        for (const tab of tabs) {
          const current = store.getState()
          const existing = current.unifiedTabsByWorktree[key] ?? []
          if (existing.some((t) => t.id === tab.id)) {
            continue
          }
          const groups = current.groupsByWorktree[key] ?? []
          const targetGroupId =
            groups.find((g) => g.id === tab.groupId)?.id ??
            groups.find((g) => g.id === current.activeGroupIdByWorktree[key])?.id ??
            groups[0]?.id
          // Restoring a preview must not close another tab when split groups collapse.
          const isPreview =
            tab.isPreview && !existing.some((t) => t.isPreview && t.groupId === targetGroupId)
          current.createUnifiedTab(key, tab.contentType, {
            ...tab,
            targetGroupId,
            isPreview,
            executionHostId: toRuntimeExecutionHostId(host),
            recordFocus: false,
            recordInteraction: false
          })
        }
      }
    }
  })
  return () => {
    stop()
    streams.closeAll()
  }
}

let installed: (() => void) | null = null

/** After restore: each capable paired server's workspaces draw from its stream from now on. */
export function showServerLayoutFrames(): void {
  if (isWebClientLocation()) {
    return
  }
  // Kept for the document's life: a re-run boot reuses the streams already open.
  installed ??= installServerLayoutFrames(useAppStore)
  if (import.meta.env.MODE === 'e2e') {
    window.__isFrameDrawnServerWorkspaceE2E = isFrameDrawnServerWorkspace
  }
}
