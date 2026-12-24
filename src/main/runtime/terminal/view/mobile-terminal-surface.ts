import { PairedRendererTerminals } from '../../session-tabs/restoration/paired-renderer-terminals'
import { TerminalTabPtys } from '../../session-tabs/terminal-retirement/terminal-tab-ptys'
import { TerminalPaneEvidence } from '../surface/terminal-pane-evidence'
import { HeadlessTerminalRecovery } from './headless-terminal-recovery'
import { isReadyMobileTerminalSurface } from './mobile-terminal-surface-readiness'
import { RendererTabShells } from './renderer-tab-shells'
import { RendererTerminalSerializer } from './renderer-terminal-serializer'
import { OrcaRuntimeWithCreateRuntimeOwnedMobileSessionTerminal } from '../launch/mobile-terminal-owned-create'
import type { RuntimeMobileSessionCreateTerminalResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { MOBILE_TERMINAL_SURFACE_TIMEOUT_MS } from './terminal-surface-deadlines'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type {
  RuntimePtyTabCloseAuthority,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'

export abstract class OrcaRuntimeWithWaitForMobileTerminalSurface extends OrcaRuntimeWithCreateRuntimeOwnedMobileSessionTerminal {
  readonly paneEvidence = new TerminalPaneEvidence({
    getTab: (tabId) => this.tabs.get(tabId),
    getLeaf: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId)),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    getPtyIncarnationId: (ptyId) => this.ptysById.get(ptyId)?.incarnationId,
    getMobileSnapshots: () => this.mobileSessionTabsByWorktree.entries()
  })

  readonly rendererTerminalSerializer = new RendererTerminalSerializer({
    getHandleRecord: (handle) => this.handles.get(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getAvailableAuthoritativeWindowId: () => this.getAvailableAuthoritativeWindowId(),
    getPtyController: () => this.ptyController
  })

  readonly headlessTerminalRecovery = new HeadlessTerminalRecovery({
    preferProviderSnapshot: (ptyId) => this.providerSnapshotPreferredPtys.add(ptyId),
    dispose: (ptyId) => this.disposeHeadlessTerminal(ptyId),
    seed: (ptyId, data, size, metadata) => this.seedHeadlessTerminal(ptyId, data, size, metadata),
    getTerminalSize: (ptyId) => this.getTerminalSize(ptyId),
    resize: (ptyId, cols, rows) => this.resizeHeadlessTerminal(ptyId, cols, rows),
    track: (ptyId, data, seq) => this.trackHeadlessTerminalData(ptyId, data, seq),
    markHydrated: (ptyId) => this.headlessHydrationState.set(ptyId, 'done')
  })

  protected readonly pairedRendererTerminals = new PairedRendererTerminals({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneOfPty: (pty) => this.paneOfPty(pty),
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    publishTerminal: (worktreeId, pty, options) =>
      this.publishPtyBackedMobileSessionTerminal(worktreeId, pty, options)
  })

  protected readonly rendererTabShells = new RendererTabShells({
    getPtys: () => this.ptysById.values(),
    paneOfPty: (pty) => this.paneOfPty(pty),
    getPendingStartupCommand: (worktreeId, tabId) =>
      this.pendingMobileTerminalCreatesByKey.get(`${worktreeId}::${tabId}`)?.startupCommand,
    hasSpawnCommand: (ptyId) => this.terminalSpawnCommandsByPtyId.has(ptyId),
    noteSpawnCommand: (ptyId, command) => this.noteTerminalSpawnCommand(ptyId, command),
    getPtyController: () => this.ptyController
  })

  protected readonly terminalTabPtys = new TerminalTabPtys({
    getPtys: () => this.ptysById.values(),
    getLeaves: () => this.leaves.values(),
    tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
    captureTerminalPaneReader: () => this.captureTerminalPaneReader()
  })

  protected waitForMobileTerminalSurface(
    worktreeId: string,
    parentTabId: string,
    options: { timeoutMs?: number; requireReady?: boolean; signal?: AbortSignal } = {}
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const timeoutMs = options.timeoutMs ?? MOBILE_TERMINAL_SURFACE_TIMEOUT_MS
    const existing = this.findMobileTerminalSurface(worktreeId, parentTabId, options)
    if (existing) {
      return Promise.resolve(existing)
    }
    if (options.signal?.aborted) {
      return Promise.reject(new Error('client_disconnected'))
    }

    return new Promise<RuntimeMobileSessionCreateTerminalResult>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        const idx = this.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.graphSyncCallbacks.splice(idx, 1)
        }
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('Timed out waiting for terminal surface after creation'))
      }, timeoutMs)
      // Why: a dead client connection cancels the wait immediately instead of running down the timeout into rollback (#7718).
      const onAbort = (): void => {
        cleanup()
        reject(new Error('client_disconnected'))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const check = (): void => {
        const next = this.findMobileTerminalSurface(worktreeId, parentTabId, options)
        if (!next) {
          return
        }
        cleanup()
        resolve(next)
      }
      this.graphSyncCallbacks.push(check)
      check()
    })
  }

  protected findMobileTerminalSurface(
    worktreeId: string,
    parentTabId: string,
    options: { requireReady?: boolean } = {}
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return null
    }
    const result = this.toMobileSessionTabsResult(snapshot)
    const tab = result.tabs.find(
      (candidate) => candidate.type === 'terminal' && candidate.parentTabId === parentTabId
    )
    if (!tab || tab.type !== 'terminal') {
      return null
    }
    const surface = {
      tab,
      publicationEpoch: result.publicationEpoch,
      snapshotVersion: result.snapshotVersion
    }
    if (options.requireReady === true && !isReadyMobileTerminalSurface(surface)) {
      return null
    }
    return surface
  }

  protected findMobileTerminalSurfaceForPty(
    worktreeId: string,
    ptyId: string
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return null
    }
    const result = this.toMobileSessionTabsResult(snapshot)
    const tabs = result.tabs.filter(
      (candidate): candidate is RuntimeMobileSessionTerminalClientTab =>
        candidate.type === 'terminal' &&
        (candidate.ptyId === ptyId ||
          candidate.parentLayout?.ptyIdsByLeafId?.[candidate.leafId] === ptyId)
    )
    if (tabs.length === 0 || new Set(tabs.map((tab) => tab.parentTabId)).size !== 1) {
      return null
    }
    return {
      tab: tabs[0]!,
      publicationEpoch: result.publicationEpoch,
      snapshotVersion: result.snapshotVersion
    }
  }

  protected resolvePtyTabCloseSurfaceAuthority(
    authority: RuntimePtyTabCloseAuthority
  ): { pty: RuntimePtyWorktreeRecord; surface: RuntimeMobileSessionCreateTerminalResult } | null {
    const live = this.getLivePtyForHandle(authority.handle)
    if (
      !live ||
      live.pty.ptyId !== authority.ptyId ||
      live.pty.worktreeId !== authority.worktreeId ||
      live.record.worktreeId !== authority.worktreeId ||
      live.pty.incarnationId !== authority.incarnationId
    ) {
      return null
    }
    // Its tab is in its list: a teammate's own workspace for theirs.
    const list = this.tabWorkspaceOf(live.pty)
    const surface = this.findMobileTerminalSurfaceForPty(list, authority.ptyId)
    if (!surface) {
      return null
    }
    const [hostId] = this.getWorkspaceSessionHostIdsForTab(list, surface.tab.parentTabId)
    const session = hostId ? (this.store?.getWorkspaceSession?.(hostId) ?? null) : null
    const sessionWorktreeId = session ? resolveTerminalSessionWorktreeId(session, list) : null
    const persistedTab = sessionWorktreeId
      ? session?.tabsByWorktree[sessionWorktreeId]?.find(
          (tab) => tab.id === surface.tab.parentTabId
        )
      : undefined
    if (persistedTab && !worktreeIdsEqual(persistedTab.worktreeId, list)) {
      return null
    }
    const paneKey = makePaneKey(surface.tab.parentTabId, surface.tab.leafId)
    const persistedPtyId =
      session?.terminalLayoutsByTabId?.[surface.tab.parentTabId]?.ptyIdsByLeafId?.[
        surface.tab.leafId
      ] ?? null
    const persistedIncarnationId = session?.terminalPtyIncarnationsByPaneKey?.[paneKey] ?? null
    if (
      (persistedPtyId && persistedPtyId !== authority.ptyId) ||
      (persistedIncarnationId && persistedIncarnationId !== authority.incarnationId)
    ) {
      return null
    }
    if (
      !this.paneEvidence.resolveSplitSource(
        list,
        surface.tab.parentTabId,
        surface.tab.leafId,
        authority.ptyId
      )
    ) {
      return null
    }
    return { pty: live.pty, surface }
  }

  // Publish live-backed pending creates in main so graph-sync stalls cannot destroy sessions (#7587).
  protected ensurePtyBackedMobileSurfaceForRendererTab(
    worktreeId: string,
    tabId: string
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const pending = this.pendingMobileTerminalCreatesByKey.get(`${worktreeId}::${tabId}`)
    if (!pending) {
      return null
    }
    const existing = this.findMobileTerminalSurface(worktreeId, tabId)
    const pty = this.rendererTabShells.findRegisteredPty(worktreeId, tabId)
    if (pty) {
      pty.runtimeSessionOwned = true
      if (pending.paired) {
        this.pairedRendererTerminals.setOwned(pty.ptyId, true)
      }
    }
    if (
      existing &&
      isReadyMobileTerminalSurface(existing) &&
      (pending.viewMode === undefined || existing.tab.viewMode === pending.viewMode)
    ) {
      // Why: the renderer's ready publication already landed with the intended mode; only a pending shell needs the main-side rescue.
      return existing
    }
    const leafId = pty ? parsePaneKey(this.paneOfPty(pty).paneKey ?? '')?.leafId : undefined
    if (!pty || !leafId) {
      return existing
    }
    this.publishPtyBackedMobileSessionTerminal(worktreeId, pty, {
      tabId,
      leafId,
      title: null,
      activate: pending.activate,
      selectIfNoActiveTab: pending.selectIfNoActiveTab,
      ...(pending.viewMode ? { viewMode: pending.viewMode } : {})
    })
    // Main-side publication must wake graph callbacks too or pending waits miss the new surface.
    for (const cb of Array.from(this.graphSyncCallbacks)) {
      cb()
    }
    return this.findMobileTerminalSurface(worktreeId, tabId)
  }
}
