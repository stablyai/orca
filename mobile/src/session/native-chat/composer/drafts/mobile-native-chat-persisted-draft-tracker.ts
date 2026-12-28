import type { MobileNativeChatSavedDraft } from './mobile-native-chat-saved-drafts'

export type RekeyedDraftEntry = {
  sourceTabId: string
  draft: MobileNativeChatSavedDraft
  incorporatedClearSeq: number
}

export type ClearedTextSnapshot = {
  readonly seq: number
  readonly clearedTextAt: ReadonlyMap<string, number>
  readonly movedTabs: ReadonlyMap<string, string>
  readonly movedAtClearSeq: ReadonlyMap<string, number>
}

export function resolveMovedTab(
  movedTabs: ReadonlyMap<string, string>,
  tabId: string
): { target: string; hops: number } {
  let current = tabId
  let hops = 0
  const seen = new Set<string>()
  while (movedTabs.has(current) && !seen.has(current)) {
    seen.add(current)
    current = movedTabs.get(current)!
    hops += 1
  }
  return { target: current, hops }
}

export function rekeyMovedEntries(
  movedTabs: ReadonlyMap<string, string>,
  drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  incorporatedClearSeq = 0
): Map<string, RekeyedDraftEntry> {
  if (movedTabs.size === 0) {
    return new Map(
      [...drafts].map(([tabId, draft]) => [
        tabId,
        { sourceTabId: tabId, draft, incorporatedClearSeq }
      ])
    )
  }
  const rekeyed = new Map<string, RekeyedDraftEntry>()
  const bestHops = new Map<string, number>()
  for (const [tabId, draft] of drafts) {
    const { target, hops } = resolveMovedTab(movedTabs, tabId)
    if (hops < (bestHops.get(target) ?? Infinity)) {
      bestHops.set(target, hops)
      rekeyed.set(target, { sourceTabId: tabId, draft, incorporatedClearSeq })
    }
  }
  return rekeyed
}

function rekeyTrackedEntries(
  movedTabs: ReadonlyMap<string, string>,
  entries: ReadonlyMap<string, RekeyedDraftEntry>
): Map<string, RekeyedDraftEntry> {
  if (movedTabs.size === 0) {
    return new Map(entries)
  }
  const rekeyed = new Map<string, RekeyedDraftEntry>()
  const bestHops = new Map<string, number>()
  for (const [tabId, entry] of entries) {
    const { target, hops } = resolveMovedTab(movedTabs, tabId)
    if (hops < (bestHops.get(target) ?? Infinity)) {
      bestHops.set(target, hops)
      rekeyed.set(target, entry)
    }
  }
  return rekeyed
}

export function rekeyMovedDrafts(
  movedTabs: ReadonlyMap<string, string>,
  drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>
): Map<string, MobileNativeChatSavedDraft> {
  if (movedTabs.size === 0) {
    return new Map(drafts)
  }
  const rekeyed = new Map<string, MobileNativeChatSavedDraft>()
  for (const [target, { draft }] of rekeyMovedEntries(movedTabs, drafts)) {
    rekeyed.set(target, draft)
  }
  return rekeyed
}

function latestClearOnPath(
  sourceTabId: string,
  movedTabs: ReadonlyMap<string, string>,
  movedAtClearSeq: ReadonlyMap<string, number>,
  clearedTextAt: ReadonlyMap<string, number>,
  minClearSeq = 0
): number {
  let current = sourceTabId
  let arrivedAfter = minClearSeq
  let latest = 0
  const seen = new Set<string>()
  while (true) {
    const clearedAt = clearedTextAt.get(current)
    if (clearedAt !== undefined && clearedAt > arrivedAfter && clearedAt > latest) {
      latest = clearedAt
    }
    if (!movedTabs.has(current) || seen.has(current)) {
      return latest
    }
    seen.add(current)
    arrivedAfter = Math.max(arrivedAfter, movedAtClearSeq.get(current) ?? 0)
    current = movedTabs.get(current)!
  }
}

export function isPathCleared(
  sourceTabId: string,
  movedTabs: ReadonlyMap<string, string>,
  movedAtClearSeq: ReadonlyMap<string, number>,
  clearedTextAt: ReadonlyMap<string, number>,
  minClearSeq = 0
): boolean {
  return latestClearOnPath(sourceTabId, movedTabs, movedAtClearSeq, clearedTextAt, minClearSeq) > 0
}

export type PersistedDraftTracker = {
  current: () => ReadonlyMap<string, MobileNativeChatSavedDraft>
  snapshotClearedText: () => ClearedTextSnapshot
  clearedTabsFor: (
    snapshot: ClearedTextSnapshot,
    unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft> | null
  ) => Set<string>
  needsClearWrite: (
    omittedText: ReadonlySet<string>,
    unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft> | null
  ) => boolean
  movedTabs: () => ReadonlyMap<string, string>
  rekey: (
    drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>
  ) => Map<string, MobileNativeChatSavedDraft>
  writeSeq: () => number
  hasUnconfirmedWrite: () => boolean
  /** True when no write is unconfirmed and, if named, that exact text is persisted for `tabId`. */
  confirmedDraft: (tabId: string, expectedText?: string) => boolean
  isCurrentCommit: (seq: number) => boolean
  beginWrite: () => number
  commit: (
    seq: number,
    kept: ReadonlyMap<string, MobileNativeChatSavedDraft>,
    observedClearSeq?: number,
    keepClearedForLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft> | null
  ) => boolean
  clearObservedClears: (
    observedClearSeq: number,
    keepTabIds?: ReadonlySet<string>,
    keepClearedForLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft> | null
  ) => void
  markAmbiguous: (seq: number) => void
  markTextCleared: (tabId: string) => void
  resetFromRead: (drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>) => void
  reconcile: (readAtSeq: number, live: ReadonlyMap<string, MobileNativeChatSavedDraft>) => void
  moveTabs: (moved: ReadonlyMap<string, string>) => void
}

export function createPersistedDraftTracker(): PersistedDraftTracker {
  let persistedEntries: ReadonlyMap<string, RekeyedDraftEntry> = new Map()
  let persisted: ReadonlyMap<string, MobileNativeChatSavedDraft> = new Map()
  const movedTabs = new Map<string, string>()
  const movedAtClearSeq = new Map<string, number>()
  const clearedTextAt = new Map<string, number>()
  let clearSeq = 0
  let writeSeq = 0
  let persistedWriteSeq = 0
  let ambiguousWriteSeq = 0

  const setPersisted = (nextEntries: Map<string, RekeyedDraftEntry>): void => {
    persistedEntries = nextEntries
    const next = new Map<string, MobileNativeChatSavedDraft>()
    for (const [tabId, { draft }] of nextEntries) {
      next.set(tabId, draft)
    }
    persisted = next
  }

  const pendingLegacyKeys = (
    unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft> | null
  ): Set<string> | undefined => {
    if (!unmigratedLegacy || unmigratedLegacy.size === 0) {
      return undefined
    }
    const keys = new Set<string>()
    for (const [sourceTabId] of unmigratedLegacy) {
      let current = sourceTabId
      const seen = new Set<string>()
      while (true) {
        keys.add(current)
        if (!movedTabs.has(current) || seen.has(current)) {
          break
        }
        seen.add(current)
        current = movedTabs.get(current)!
      }
    }
    return keys
  }

  const clearObservedClears = (
    observedClearSeq: number,
    keepTabIds?: ReadonlySet<string>,
    keepClearedForLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft> | null
  ): void => {
    const keepLegacy = pendingLegacyKeys(keepClearedForLegacy)
    for (const [tabId, clearedAt] of clearedTextAt) {
      if (clearedAt <= observedClearSeq && !keepTabIds?.has(tabId) && !keepLegacy?.has(tabId)) {
        clearedTextAt.delete(tabId)
      }
    }
  }

  return {
    current: () => persisted,
    snapshotClearedText: () => ({
      seq: clearSeq,
      clearedTextAt: new Map(clearedTextAt),
      movedTabs: new Map(movedTabs),
      movedAtClearSeq: new Map(movedAtClearSeq)
    }),
    clearedTabsFor: (snapshot, unmigratedLegacy) => {
      const cleared = new Set<string>()
      for (const [target, { sourceTabId, incorporatedClearSeq }] of persistedEntries) {
        if (
          isPathCleared(
            sourceTabId,
            snapshot.movedTabs,
            snapshot.movedAtClearSeq,
            snapshot.clearedTextAt,
            incorporatedClearSeq
          )
        ) {
          cleared.add(target)
        }
      }
      if (unmigratedLegacy && unmigratedLegacy.size > 0) {
        for (const [target, { sourceTabId }] of rekeyMovedEntries(movedTabs, unmigratedLegacy)) {
          if (
            !persistedEntries.has(target) &&
            isPathCleared(
              sourceTabId,
              snapshot.movedTabs,
              snapshot.movedAtClearSeq,
              snapshot.clearedTextAt
            )
          ) {
            cleared.add(target)
          }
        }
      }
      return cleared
    },
    needsClearWrite: (omittedText, unmigratedLegacy) => {
      if (clearedTextAt.size === 0) {
        return false
      }
      if (writeSeq > persistedWriteSeq) {
        return true
      }
      for (const tabId of omittedText) {
        const entry = persistedEntries.get(tabId)
        const sourceTabId = entry?.sourceTabId ?? tabId
        if (
          isPathCleared(
            sourceTabId,
            movedTabs,
            movedAtClearSeq,
            clearedTextAt,
            entry?.incorporatedClearSeq ?? 0
          )
        ) {
          return true
        }
      }
      if (unmigratedLegacy && unmigratedLegacy.size > 0) {
        for (const [, { sourceTabId }] of rekeyMovedEntries(movedTabs, unmigratedLegacy)) {
          if (isPathCleared(sourceTabId, movedTabs, movedAtClearSeq, clearedTextAt)) {
            return true
          }
        }
      }
      return false
    },
    movedTabs: () => movedTabs,
    rekey: (drafts) => rekeyMovedDrafts(movedTabs, drafts),
    writeSeq: () => writeSeq,
    hasUnconfirmedWrite: () => writeSeq > persistedWriteSeq,
    confirmedDraft: (tabId, expectedText) =>
      writeSeq <= persistedWriteSeq &&
      (expectedText === undefined ||
        persisted.get(resolveMovedTab(movedTabs, tabId).target)?.text === expectedText),
    isCurrentCommit: (seq) => seq === persistedWriteSeq && ambiguousWriteSeq <= persistedWriteSeq,
    beginWrite: () => ++writeSeq,
    commit: (seq, kept, observedClearSeq = 0, keepClearedForLegacy = null) => {
      if (seq > persistedWriteSeq && seq >= ambiguousWriteSeq) {
        persistedWriteSeq = seq
        setPersisted(rekeyMovedEntries(movedTabs, kept, observedClearSeq))
        clearObservedClears(observedClearSeq, undefined, keepClearedForLegacy)
        return true
      }
      return false
    },
    clearObservedClears,
    markAmbiguous: (seq) => {
      if (seq > ambiguousWriteSeq) {
        ambiguousWriteSeq = seq
      }
    },
    markTextCleared: (tabId) => {
      const { target } = resolveMovedTab(movedTabs, tabId)
      clearedTextAt.set(target, ++clearSeq)
    },
    resetFromRead: (drafts) => {
      setPersisted(rekeyMovedEntries(movedTabs, drafts))
      persistedWriteSeq = writeSeq
      ambiguousWriteSeq = writeSeq
    },
    reconcile: (readAtSeq, live) => {
      if (persistedWriteSeq <= readAtSeq && ambiguousWriteSeq <= readAtSeq) {
        setPersisted(rekeyMovedEntries(movedTabs, live))
        persistedWriteSeq = Math.max(persistedWriteSeq, readAtSeq)
      }
    },
    moveTabs: (moved) => {
      if (moved.size === 0) {
        return
      }
      const changed: [string, string][] = []
      for (const [from, to] of moved) {
        if (movedTabs.get(from) !== to) {
          changed.push([from, to])
        }
      }
      if (changed.length === 0) {
        return
      }
      // Fold any clears already reached along existing move paths before rewriting or deleting edges.
      const folded: [string, number][] = []
      for (const src of movedTabs.keys()) {
        const latest = latestClearOnPath(src, movedTabs, movedAtClearSeq, clearedTextAt)
        if (latest > (clearedTextAt.get(src) ?? 0)) {
          folded.push([src, latest])
        }
      }
      for (const [src, latest] of folded) {
        clearedTextAt.set(src, latest)
      }
      for (const [from, to] of changed) {
        movedTabs.delete(to)
        movedAtClearSeq.delete(to)
        movedTabs.set(from, to)
        movedAtClearSeq.set(from, clearSeq)
      }
      setPersisted(rekeyTrackedEntries(movedTabs, persistedEntries))
    }
  }
}
