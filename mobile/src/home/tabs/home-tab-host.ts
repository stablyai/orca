import AsyncStorage from '@react-native-async-storage/async-storage'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { notifyHostAction } from '../../host-catalog/host-action'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'

export type HomeTabHostId = 'usage' | 'automations'

const HOME_TAB_HOST_IDS: readonly HomeTabHostId[] = ['usage', 'automations']
const STORAGE_READ_TIMEOUT_MS = 3_000

function storageKey(tab: HomeTabHostId): string {
  return `orca:homeTabHost:${tab}`
}

export function readStoredHomeTabHost(tab: HomeTabHostId) {
  return AsyncStorage.getItem(storageKey(tab))
}

type TabStorageStatus = 'pending' | 'loaded' | 'failed'

type HomeTabHostEntry = {
  readonly status: TabStorageStatus
  /** Persisted or explicitly picked host ID; never auto-written after a failed storage read. */
  readonly savedId: string | null
  /** In-memory sticky host ID kept across reconnects when storage failed or savedId is unavailable. */
  readonly sessionId: string | null
}

export type UseHomeTabHostOptions = {
  /** Connectable paired desktops, in fallback preference order. */
  hosts: readonly HostProfile[]
  /** Currently connected desktops, preferred when picking an initial default. */
  preferred: readonly HostProfile[]
  /** All paired desktop entries, including desktops whose credentials are temporarily unavailable. */
  catalog: readonly HostCatalogEntry[]
  /** Whether the initial host catalog read has settled (even if it failed). */
  catalogLoaded: boolean
  /** Whether `catalog` came from a successful read and can prove a desktop was unpaired. */
  catalogAuthoritative: boolean
}

type LatchAction = {
  readonly scope: 'persisted' | 'session'
  readonly hostId: string | null
}

type HomeTabHostResolution = {
  host: HostProfile | null
  loading: boolean
  latch: LatchAction | null
}

const INITIAL_ENTRY: HomeTabHostEntry = {
  status: 'pending',
  savedId: null,
  sessionId: null
}

let snapshot: Record<HomeTabHostId, HomeTabHostEntry> = {
  usage: INITIAL_ENTRY,
  automations: INITIAL_ENTRY
}

const listeners = createListenerSet()
const writeRevision: Record<HomeTabHostId, number> = { usage: 0, automations: 0 }
// Last value confirmed on disk per tab; stays stale after a rejected write so re-picking retries.
const persistedId: Record<HomeTabHostId, string | null | undefined> = {
  usage: undefined,
  automations: undefined
}
const writeChain: Record<HomeTabHostId, Promise<void>> = {
  usage: Promise.resolve(),
  automations: Promise.resolve()
}
const hydrationPromises: Record<HomeTabHostId, Promise<void> | null> = {
  usage: null,
  automations: null
}

function setTabEntry(tab: HomeTabHostId, next: HomeTabHostEntry): void {
  const prev = snapshot[tab]
  if (
    prev.status === next.status &&
    prev.savedId === next.savedId &&
    prev.sessionId === next.sessionId
  ) {
    return
  }
  snapshot = { ...snapshot, [tab]: next }
  listeners.notify()
}

function enqueueTabWrite(tab: HomeTabHostId, task: () => Promise<void>): Promise<void> {
  const next = writeChain[tab].then(task).catch(() => undefined)
  writeChain[tab] = next
  return next
}

function hydrateTab(tab: HomeTabHostId): Promise<void> {
  if (hydrationPromises[tab]) {
    return hydrationPromises[tab]
  }
  const readRevision = writeRevision[tab]
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('storage read timeout')), STORAGE_READ_TIMEOUT_MS)
  })
  const load = Promise.race([readStoredHomeTabHost(tab), timeout])
    .then((raw) => {
      if (writeRevision[tab] !== readRevision) {
        const latest = snapshot[tab]
        if (latest.status === 'pending') {
          setTabEntry(tab, { ...latest, status: 'loaded' })
        }
        return
      }
      const savedId = typeof raw === 'string' && raw.length > 0 ? raw : null
      persistedId[tab] = savedId
      setTabEntry(tab, { status: 'loaded', savedId, sessionId: savedId })
    })
    .catch(() => {
      const latest = snapshot[tab]
      if (latest.status === 'pending') {
        setTabEntry(tab, { ...latest, status: 'failed' })
      }
    })
    .finally(() => {
      clearTimeout(timer)
    })
  hydrationPromises[tab] = load
  return load
}

/** Preloads persisted per-tab desktop choices once per launch; safe to call repeatedly. */
export function hydrateHomeTabHosts(): Promise<void> {
  return Promise.all(HOME_TAB_HOST_IDS.map(hydrateTab)).then(() => undefined)
}

function pickHomeTabHost(tab: HomeTabHostId, hostId: string): void {
  const current = snapshot[tab]
  if (
    current.status === 'loaded' &&
    current.savedId === hostId &&
    current.sessionId === hostId &&
    persistedId[tab] === hostId
  ) {
    return
  }
  const nextRevision = ++writeRevision[tab]
  setTabEntry(tab, { ...current, savedId: hostId, sessionId: hostId })
  void enqueueTabWrite(tab, async () => {
    if (writeRevision[tab] !== nextRevision) {
      return
    }
    await AsyncStorage.setItem(storageKey(tab), hostId)
    if (tab === 'usage') {
      notifyHostAction('select-usage', hostId)
    }
    persistedId[tab] = hostId
    if (
      writeRevision[tab] === nextRevision &&
      snapshot[tab].savedId === hostId &&
      snapshot[tab].status !== 'loaded'
    ) {
      setTabEntry(tab, { ...snapshot[tab], status: 'loaded' })
    }
  })
}

function latchHomeTabHost(
  tab: HomeTabHostId,
  scope: LatchAction['scope'],
  hostId: string | null
): void {
  const current = snapshot[tab]
  if (current.status === 'pending') {
    return
  }
  if (scope === 'session' || current.status === 'failed') {
    // Keep savedId untouched on credential gaps, or drop an unpersisted failed pick on unpair.
    const nextSavedId = scope === 'persisted' ? null : current.savedId
    if (current.savedId === nextSavedId && current.sessionId === hostId) {
      return
    }
    if (scope === 'persisted' && current.savedId !== null) {
      writeRevision[tab] += 1
    }
    setTabEntry(tab, { ...current, savedId: nextSavedId, sessionId: hostId })
    return
  }
  if (current.savedId === hostId && current.sessionId === hostId) {
    return
  }
  const nextRevision = ++writeRevision[tab]
  setTabEntry(tab, { status: 'loaded', savedId: hostId, sessionId: hostId })
  void enqueueTabWrite(tab, async () => {
    if (writeRevision[tab] !== nextRevision) {
      return
    }
    const key = storageKey(tab)
    await (hostId === null ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, hostId))
    if (tab === 'usage' && hostId) {
      notifyHostAction('select-usage', hostId)
    }
    persistedId[tab] = hostId
  })
}

function resolveHomeTabHost(
  entry: HomeTabHostEntry,
  options: UseHomeTabHostOptions
): HomeTabHostResolution {
  if (!options.catalogLoaded || (entry.status === 'pending' && entry.savedId === null)) {
    return { host: null, loading: true, latch: null }
  }

  if (entry.savedId !== null) {
    const savedHost = options.hosts.find((candidate) => candidate.id === entry.savedId)
    if (savedHost) {
      return { host: savedHost, loading: false, latch: null }
    }
    // Still paired (credentials unavailable) or catalog read failed: preserve savedId and keep
    // any fallback sticky in memory until the saved desktop is connectable again.
    const stillPairedOrUnknown =
      !options.catalogAuthoritative ||
      options.catalog.some((candidate) => candidate.id === entry.savedId)
    if (stillPairedOrUnknown) {
      const sessionHost =
        entry.sessionId !== null
          ? options.hosts.find((candidate) => candidate.id === entry.sessionId)
          : undefined
      if (sessionHost) {
        return { host: sessionHost, loading: false, latch: null }
      }
      const fallback = options.preferred[0] ?? options.hosts[0] ?? null
      return {
        host: fallback,
        loading: false,
        latch:
          entry.status !== 'pending' && fallback ? { scope: 'session', hostId: fallback.id } : null
      }
    }
    const fallback = options.preferred[0] ?? options.hosts[0] ?? null
    return {
      host: fallback,
      loading: false,
      latch:
        entry.status !== 'pending' ? { scope: 'persisted', hostId: fallback?.id ?? null } : null
    }
  }

  const sessionHost =
    entry.sessionId !== null
      ? options.hosts.find((candidate) => candidate.id === entry.sessionId)
      : undefined
  if (sessionHost) {
    return { host: sessionHost, loading: false, latch: null }
  }
  const fallback = options.preferred[0] ?? options.hosts[0] ?? null
  if (!fallback) {
    const clearStaleSession =
      entry.sessionId !== null &&
      options.catalogAuthoritative &&
      !options.catalog.some((candidate) => candidate.id === entry.sessionId)
    return {
      host: null,
      loading: false,
      latch: clearStaleSession ? { scope: 'session', hostId: null } : null
    }
  }
  return {
    host: fallback,
    loading: false,
    latch: { scope: entry.status === 'loaded' ? 'persisted' : 'session', hostId: fallback.id }
  }
}

/**
 * The desktop a per-desktop Home tab shows; it stays put across reconnects and app restarts
 * until the user picks another desktop or unpairs it.
 */
export function useHomeTabHost(
  tab: HomeTabHostId,
  options: UseHomeTabHostOptions
): { host: HostProfile | null; loading: boolean; pick: (hostId: string) => void } {
  const getSnapshot = useCallback(() => snapshot[tab], [tab])
  const entry = useSyncExternalStore(listeners.subscribe, getSnapshot)
  useEffect(() => {
    void hydrateHomeTabHosts()
  }, [])
  const resolved = resolveHomeTabHost(entry, options)
  const latchScope = resolved.latch?.scope ?? null
  const latchHostId = resolved.latch?.hostId ?? null
  useEffect(() => {
    if (latchScope !== null) {
      latchHomeTabHost(tab, latchScope, latchHostId)
    }
  }, [tab, latchScope, latchHostId])
  const pick = useCallback(
    (hostId: string) => {
      pickHomeTabHost(tab, hostId)
    },
    [tab]
  )
  return { host: resolved.host, loading: resolved.loading, pick }
}
