import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { parseLegacyNumericPaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { paneCacheKeyMatchesTab } from './pane-cache-keys'
import type { PaneKeyAliasEntry, PaneKeyAliases } from './pane-key-aliases'

export type RetiredPaneAlias = { physicalPaneKey: string; entry: PaneKeyAliasEntry }

/** What one retirement fenced, so a re-attach can lift exactly that set and no more. */
export type RetiredPaneFence = {
  paneKeys: readonly string[]
  aliases: readonly RetiredPaneAlias[]
  closed?: true
  retirementIdsByPaneKey: Record<string, string>
}

// Bound closed-tab memory across long sessions.
export const CLOSED_AGENT_STATUS_TAB_IDS_MAX = 1024

export const CLOSED_AGENT_STATUS_PANE_KEYS_MAX = 1024

export const RETIRED_PANE_FENCES_MAX = 1024

export type RelayLaunchHandle = {
  signal: AbortSignal
  release: () => void
}

type RelayLaunchEntry = {
  controller: AbortController
  ptyId?: string
}

/** Which tabs and panes were closed or retired, so their old agents stay out until a return lifts it. */
export class PaneRetirementFences {
  private readonly relayLaunches = new Map<string, Set<RelayLaunchEntry>>()
  private readonly closedTabIds = new Set<string>()
  private readonly closedPaneKeys = new Set<string>()
  // Index every retired alias so reattachment finds the full fence; eviction falls back to single-key lifting.
  private readonly fencesByPaneKey = new Map<string, RetiredPaneFence>()

  constructor(
    private readonly rows: HookListenerState['lastStatusByPaneKey'],
    private readonly aliases: PaneKeyAliases
  ) {}

  // Keep any incumbent alive until a fresh spawn commits, pane retires, or the old PTY exits.
  beginRelayLaunch(paneKey: string, ptyId?: string): RelayLaunchHandle {
    if (this.isShut(this.aliases.resolve(paneKey))) {
      return { signal: AbortSignal.abort(), release: () => {} }
    }
    const controller = new AbortController()
    const entry: RelayLaunchEntry = { controller, ptyId }
    let entries = this.relayLaunches.get(paneKey)
    if (!entries) {
      entries = new Set()
      this.relayLaunches.set(paneKey, entries)
    }
    entries.add(entry)
    return {
      signal: controller.signal,
      release: () => {
        if (entries.delete(entry)) {
          if (entries.size === 0 && this.relayLaunches.get(paneKey) === entries) {
            this.relayLaunches.delete(paneKey)
          }
          controller.abort()
        }
      }
    }
  }

  /** A fresh PTY owns the pane: revoke superseded launches on this key and its aliases. */
  commitRelayLaunch(paneKey: string, ptyId: string): void {
    for (const key of this.aliases.withAliases(paneKey)) {
      const entries = this.relayLaunches.get(key)
      if (!entries) {
        continue
      }
      for (const entry of entries) {
        if (entry.ptyId !== ptyId) {
          entries.delete(entry)
          entry.controller.abort()
        }
      }
      if (entries.size === 0) {
        this.relayLaunches.delete(key)
      }
    }
  }

  endRelayLaunch(paneKey: string, options?: { onlyUnowned?: true }): void {
    const entries = this.relayLaunches.get(paneKey)
    if (!entries) {
      return
    }
    for (const entry of entries) {
      if (options?.onlyUnowned && entry.ptyId !== undefined) {
        continue
      }
      entries.delete(entry)
      entry.controller.abort()
    }
    if (entries.size === 0) {
      this.relayLaunches.delete(paneKey)
    }
  }

  endRelayLaunchForPty(ptyId: string): void {
    for (const [key, entries] of this.relayLaunches) {
      for (const entry of entries) {
        if (entry.ptyId === ptyId) {
          entries.delete(entry)
          entry.controller.abort()
        }
      }
      if (entries.size === 0) {
        this.relayLaunches.delete(key)
      }
    }
  }

  /** Fences `paneKey` with every key that reaches it, and drops those aliases. */
  retire(paneKey: string, retirementId?: string): { paneKeys: Set<string>; aliasChanged: boolean } {
    const ownerPaneKey = this.aliases.resolve(paneKey)
    const previousFence = this.fencesByPaneKey.get(ownerPaneKey)
    const paneKeys = new Set([paneKey, ownerPaneKey])
    for (const key of previousFence?.paneKeys ?? []) {
      if (this.fencesByPaneKey.get(key) === previousFence && this.closedPaneKeys.has(key)) {
        paneKeys.add(key)
      }
    }
    const retiredAliases: RetiredPaneAlias[] = (previousFence?.aliases ?? []).filter(
      ({ physicalPaneKey, entry }) =>
        paneKeys.has(physicalPaneKey) && paneKeys.has(entry.stablePaneKey)
    )
    let aliasChanged = false
    for (const [physicalPaneKey, entry] of this.aliases) {
      if (physicalPaneKey === paneKey || entry.stablePaneKey === ownerPaneKey) {
        this.aliases.delete(physicalPaneKey)
        retiredAliases.push({ physicalPaneKey, entry })
        paneKeys.add(physicalPaneKey)
        paneKeys.add(entry.stablePaneKey)
        aliasChanged = true
      }
    }
    this.recordFence(
      paneKeys,
      retiredAliases,
      this.isTabClosed(ownerPaneKey) ? undefined : retirementId
    )
    return { paneKeys, aliasChanged }
  }

  isPaneClosed(paneKey: string): boolean {
    return this.closedPaneKeys.has(paneKey)
  }

  reopenPane(paneKey: string): void {
    this.closedPaneKeys.delete(paneKey)
  }

  /** Nothing in the pane may report again: its tab is closed. */
  isShut(paneKey: string): boolean {
    return this.isTabClosed(paneKey) || this.fencesByPaneKey.get(paneKey)?.closed === true
  }

  /** Whether a key the pane was retired with has since moved to another fence, or lost its own. */
  hasSplitFence(paneKey: string): boolean {
    const fence = this.fencesByPaneKey.get(paneKey)
    return (
      fence?.aliases.some(
        ({ physicalPaneKey, entry }) =>
          this.fencesByPaneKey.get(physicalPaneKey) !== fence ||
          this.fencesByPaneKey.get(entry.stablePaneKey) !== fence
      ) === true
    )
  }

  closeTab(tabId: string): void {
    // Refresh insertion order so only the oldest closed tabs are evicted.
    this.closedTabIds.delete(tabId)
    this.closedTabIds.add(tabId)
    for (const key of this.relayLaunches.keys()) {
      if (paneCacheKeyMatchesTab(this.aliases.resolve(key), tabId)) {
        this.endRelayLaunch(key)
      }
    }
    for (const key of this.rows.keys()) {
      if (
        (parsePaneKey(key)?.tabId ?? parseLegacyNumericPaneKey(key)?.tabId) === tabId &&
        !this.fencesByPaneKey.has(key)
      ) {
        this.recordFence(new Set([key]), [])
      }
    }
    for (const [key, fence] of this.fencesByPaneKey) {
      const ownerTabId = parsePaneKey(key)?.tabId ?? parseLegacyNumericPaneKey(key)?.tabId
      if (ownerTabId === tabId) {
        fence.retirementIdsByPaneKey = {}
        fence.closed = true
      }
    }
    while (this.closedTabIds.size > CLOSED_AGENT_STATUS_TAB_IDS_MAX) {
      const oldest = this.closedTabIds.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.closedTabIds.delete(oldest)
    }
  }

  // Detached fences can span tabs; resolve stable and legacy keys for the closed-tab check.
  isTabClosed(paneKey: string): boolean {
    const tabId =
      parsePaneKey(paneKey)?.tabId ?? parseLegacyNumericPaneKey(paneKey)?.tabId ?? undefined
    return tabId !== undefined && this.closedTabIds.has(tabId)
  }

  takeRestartId(paneKey: string): string | undefined {
    const fence = this.fencesByPaneKey.get(paneKey)
    const id = fence?.retirementIdsByPaneKey[paneKey]
    if (fence) {
      fence.retirementIdsByPaneKey = {}
    }
    return id
  }

  private recordFence(
    paneKeys: ReadonlySet<string>,
    aliases: readonly RetiredPaneAlias[],
    retirementId?: string
  ): void {
    const closed = [...paneKeys].some(
      (key) => this.fencesByPaneKey.get(key)?.closed || this.isTabClosed(key)
    )
    const retirementIdsByPaneKey: Record<string, string> = {}
    for (const key of paneKeys) {
      const id = closed ? undefined : retirementId
      if (id) {
        retirementIdsByPaneKey[key] = id
      }
    }
    const fence: RetiredPaneFence = {
      paneKeys: [...paneKeys],
      aliases,
      retirementIdsByPaneKey,
      ...(closed ? { closed: true as const } : {})
    }
    for (const key of paneKeys) {
      // Refresh insertion order so only the oldest fences are evicted.
      this.fencesByPaneKey.delete(key)
      this.fencesByPaneKey.set(key, fence)
    }
    while (this.fencesByPaneKey.size > RETIRED_PANE_FENCES_MAX) {
      const oldest = this.fencesByPaneKey.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.fencesByPaneKey.delete(oldest)
    }
  }

  closePane(paneKey: string): void {
    this.endRelayLaunch(paneKey)
    this.closedPaneKeys.delete(paneKey)
    this.closedPaneKeys.add(paneKey)
    while (this.closedPaneKeys.size > CLOSED_AGENT_STATUS_PANE_KEYS_MAX) {
      const oldest = this.closedPaneKeys.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.closedPaneKeys.delete(oldest)
    }
  }

  // Restore the full alias fence; detached processes still post old keys, but closed tabs stay fenced.
  private liftFence(fence: RetiredPaneFence): void {
    let aliasChanged = false
    for (const { physicalPaneKey, entry } of fence.aliases) {
      if (
        this.fencesByPaneKey.get(physicalPaneKey) !== fence ||
        this.fencesByPaneKey.get(entry.stablePaneKey) !== fence ||
        this.isTabClosed(physicalPaneKey) ||
        this.isTabClosed(entry.stablePaneKey) ||
        // A newer binding supersedes the retired alias.
        this.aliases.has(physicalPaneKey)
      ) {
        continue
      }
      this.aliases.set(physicalPaneKey, entry)
      aliasChanged = true
    }
    for (const key of fence.paneKeys) {
      if (this.fencesByPaneKey.get(key) === fence) {
        this.fencesByPaneKey.delete(key)
      }
    }
    if (aliasChanged) {
      this.aliases.evictOldest()
      this.aliases.notifyPersistence()
    }
  }

  restorePane(paneKey: string): boolean {
    const ownerPaneKey = this.aliases.resolve(paneKey)
    if (this.isTabClosed(ownerPaneKey)) {
      return false
    }
    // Reattachment disproves pane retirement immediately; idle agents may never post another hook (STA-4114).
    const fence = this.fencesByPaneKey.get(paneKey) ?? this.fencesByPaneKey.get(ownerPaneKey)
    let restored = false
    for (const key of new Set([paneKey, ownerPaneKey, ...(fence?.paneKeys ?? [])])) {
      if ((fence && this.fencesByPaneKey.get(key) !== fence) || this.isTabClosed(key)) {
        continue
      }
      if (this.closedPaneKeys.delete(key)) {
        restored = true
      }
    }
    if (fence) {
      this.liftFence(fence)
    }
    return restored
  }

  clear(): void {
    for (const key of this.relayLaunches.keys()) {
      this.endRelayLaunch(key)
    }
    this.closedTabIds.clear()
    this.closedPaneKeys.clear()
    this.fencesByPaneKey.clear()
  }
}
