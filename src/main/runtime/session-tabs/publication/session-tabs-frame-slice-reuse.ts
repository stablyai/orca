// Slice-level version stamp and O(1) reuse check for cached session-tabs frames.

import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type SessionTabsSliceStamp = {
  readonly graphStatus: string
  readonly authoritativeWindowId: number | null
  readonly rendererGeneration: string | null
  readonly hostTerminalTheme: unknown
  readonly bots: unknown
  readonly teammateHomesSession: unknown
  readonly ownedWorkspaces: ReadonlySet<string> | null
  readonly terminalIdentityRevision: number | undefined
  readonly replicaPoolVersion: number
  readonly agentStatusVersion: string | undefined
  readonly storeWriteVersion: number | undefined
  readonly structuredStoreRevision: number | null | undefined
}

export type SessionTabsFreshnessMeta = {
  readonly sliceStamp: SessionTabsSliceStamp
  readonly deliverySource: unknown
  readonly acceptedRendererSnapshot: unknown
  readonly owned: boolean
  readonly hasAgentSessions: boolean
  readonly hasBrowserTabs: boolean
  readonly hasTerminalTabs: boolean
  readonly hasBoundLeafPty: boolean
  readonly hasProviderSessionTerminal: boolean
}

export type SessionTabsSliceReuseContext = {
  readonly livePtyWorktrees: ReadonlySet<string>
  readonly hasProviderSnapshotFallback: boolean
  readonly sliceStamp: SessionTabsSliceStamp
}

export type SessionTabsSliceReuseDeps = {
  readonly hasOwedVersion: (worktreeId: string) => boolean
  readonly deliverySource: (worktreeId: string) => unknown
  readonly getAcceptedRendererSnapshot: (worktreeId: string) => unknown
  readonly hasLiveBrowserTabs: (worktreeId: string) => boolean
}

/** Reuse a cached frame without per-tab token recomputation when no external status, ownership, or version input changed. */
export function canReuseSessionTabsWithSliceStamp(
  meta: SessionTabsFreshnessMeta | undefined,
  snapshot: RuntimeMobileSessionTabsSnapshot,
  ctx: SessionTabsSliceReuseContext,
  deps: SessionTabsSliceReuseDeps
): boolean {
  if (!meta || meta.hasBoundLeafPty || ctx.hasProviderSnapshotFallback) {
    return false
  }
  const worktreeId = snapshot.worktree
  if (deps.hasOwedVersion(worktreeId) || ctx.livePtyWorktrees.has(worktreeId)) {
    return false
  }
  if (
    !Object.is(meta.deliverySource, deps.deliverySource(worktreeId)) ||
    !Object.is(meta.acceptedRendererSnapshot, deps.getAcceptedRendererSnapshot(worktreeId))
  ) {
    return false
  }
  const prev = meta.sliceStamp
  const curr = ctx.sliceStamp
  if (
    prev.graphStatus !== curr.graphStatus ||
    prev.authoritativeWindowId !== curr.authoritativeWindowId ||
    prev.rendererGeneration !== curr.rendererGeneration ||
    !Object.is(prev.hostTerminalTheme, curr.hostTerminalTheme) ||
    !Object.is(prev.bots, curr.bots) ||
    !Object.is(prev.teammateHomesSession, curr.teammateHomesSession)
  ) {
    return false
  }
  const ownedNow =
    prev.ownedWorkspaces === curr.ownedWorkspaces
      ? meta.owned
      : curr.ownedWorkspaces
        ? curr.ownedWorkspaces.has(worktreeId)
        : false
  if (meta.owned !== ownedNow) {
    return false
  }
  if (meta.hasBrowserTabs && deps.hasLiveBrowserTabs(worktreeId)) {
    return false
  }
  if (meta.hasAgentSessions) {
    if (
      curr.agentStatusVersion === undefined ||
      prev.agentStatusVersion !== curr.agentStatusVersion ||
      curr.storeWriteVersion === undefined ||
      prev.storeWriteVersion !== curr.storeWriteVersion ||
      curr.structuredStoreRevision === undefined ||
      !Object.is(prev.structuredStoreRevision, curr.structuredStoreRevision)
    ) {
      return false
    }
  }
  if (meta.hasTerminalTabs) {
    if (
      curr.terminalIdentityRevision === undefined ||
      prev.terminalIdentityRevision !== curr.terminalIdentityRevision ||
      prev.replicaPoolVersion !== curr.replicaPoolVersion ||
      curr.agentStatusVersion === undefined ||
      prev.agentStatusVersion !== curr.agentStatusVersion
    ) {
      return false
    }
    if (
      meta.hasProviderSessionTerminal &&
      (curr.storeWriteVersion === undefined || prev.storeWriteVersion !== curr.storeWriteVersion)
    ) {
      return false
    }
  }
  return true
}

/** Tracks store state writes without retaining prior stores; returns undefined for mock stores lacking `onStateWritten`. */
export class StoreWriteVersionTracker {
  private watchedStore: unknown = undefined
  private stopWatching: (() => void) | null = null
  private version = 0

  read(
    store: {
      onStateWritten?: (listener: () => void) => () => void
    } | null
  ): number | undefined {
    if (store === null) {
      if (this.watchedStore !== null) {
        this.stopWatching?.()
        this.stopWatching = null
        this.watchedStore = null
        this.version += 1
      }
      return this.version
    }
    if (typeof store.onStateWritten !== 'function') {
      return undefined
    }
    if (store !== this.watchedStore) {
      this.stopWatching?.()
      this.watchedStore = store
      this.version += 1
      this.stopWatching = store.onStateWritten(() => {
        this.version += 1
      })
    }
    return this.version
  }
}
