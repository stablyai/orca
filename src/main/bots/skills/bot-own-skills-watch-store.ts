// Bounded LRU registry and pure state helpers for per-bot own-skills watchers.
import type { FSWatcher } from 'node:fs'
import { BoundedMap } from '../../../shared/collections/bounded-map'

export type SkillsWatchMode = 'attaching' | 'watching' | 'missing-skills-dir' | 'fallback'
export type SkillsDirIdentity = { dev: bigint; ino: bigint }

export const MAX_WATCHED_BOTS = 64
export const MAX_DIRTY_ENTRIES_BEFORE_FULL = 64
export const MAX_SEEN_FILE_SIGS = 2_048
export const WATCH_DEBOUNCE_MS = 25
export const WATCH_FOLLOWUP_GAP_MS = 500
export const WATCH_IDLE_CLOSE_MS = 10 * 60 * 1_000

export type BotSkillsWatch = {
  botId: string
  home: string
  skillsDir: string | null
  skillsDirIdentity: SkillsDirIdentity | null
  mode: SkillsWatchMode
  watcher: FSWatcher | null
  dirtyAll: boolean
  dirtyEntries: Set<string>
  seenFileSigs: BoundedMap<string, { sig: string; atimeNs: bigint; seenAtNs: bigint }>
  attachedAtNs: bigint
  eventVersion: number
  flushRequested: boolean
  lastSyncFinishedAtMs: number
  debounceTimer: ReturnType<typeof setTimeout> | null
  idleTimer: ReturnType<typeof setTimeout> | null
  probeInFlight: boolean
  attachInFlight: Promise<void> | null
  generation: number
}

export function createBotSkillsWatchEntry(botId: string, home: string): BotSkillsWatch {
  return {
    botId,
    home,
    skillsDir: null,
    skillsDirIdentity: null,
    mode: 'attaching',
    watcher: null,
    dirtyAll: false,
    dirtyEntries: new Set(),
    seenFileSigs: new BoundedMap<string, { sig: string; atimeNs: bigint; seenAtNs: bigint }>({
      maxEntries: MAX_SEEN_FILE_SIGS
    }),
    attachedAtNs: 0n,
    eventVersion: 0,
    flushRequested: false,
    lastSyncFinishedAtMs: 0,
    debounceTimer: null,
    idleTimer: null,
    probeInFlight: false,
    attachInFlight: null,
    generation: 0
  }
}

export type SkillWatchEventTarget =
  | { kind: 'ignore' }
  | { kind: 'full' }
  | { kind: 'entry'; name: string }

export function topLevelSkillEntry(
  filename: string | Buffer | null | undefined
): SkillWatchEventTarget {
  if (filename == null) {
    return { kind: 'full' }
  }
  const text = typeof filename === 'string' ? filename : filename.toString()
  if (text.length === 0) {
    return { kind: 'full' }
  }
  const sepIndex = text.search(/[\\/]/)
  const top = sepIndex === -1 ? text : text.slice(0, sepIndex)
  if (!top || top === '..') {
    return { kind: 'full' }
  }
  return top.startsWith('.') ? { kind: 'ignore' } : { kind: 'entry', name: top }
}

export function closeNativeSkillsWatcher(entry: BotSkillsWatch): void {
  const active = entry.watcher
  entry.watcher = null
  if (active) {
    try {
      active.close()
    } catch {
      // Closing an already-errored native watcher can throw on some platforms.
    }
  }
}

export function clearSkillsWatchTimers(entry: BotSkillsWatch): void {
  if (entry.debounceTimer) {
    clearTimeout(entry.debounceTimer)
    entry.debounceTimer = null
  }
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = null
  }
}

export function markSkillsWatchDirtyAll(entry: BotSkillsWatch): void {
  entry.eventVersion += 1
  entry.dirtyAll = true
  entry.dirtyEntries.clear()
}

export function markSkillsWatchDirtyEntry(entry: BotSkillsWatch, name: string): void {
  entry.eventVersion += 1
  if (entry.dirtyAll) {
    return
  }
  if (entry.dirtyEntries.size >= MAX_DIRTY_ENTRIES_BEFORE_FULL) {
    entry.dirtyAll = true
    entry.dirtyEntries.clear()
    return
  }
  entry.dirtyEntries.add(name)
}

export function hasPendingSkillsDirty(entry: BotSkillsWatch): boolean {
  return entry.dirtyAll || entry.dirtyEntries.size > 0
}

export function restoreIncompleteSkillsDirty(
  entry: BotSkillsWatch,
  changedEntries: ReadonlySet<string> | undefined
): void {
  if (changedEntries && !entry.dirtyAll) {
    changedEntries.forEach((name) => entry.dirtyEntries.add(name))
  } else {
    markSkillsWatchDirtyAll(entry)
  }
}

export function computeSkillsSyncDelayMs(entry: BotSkillsWatch, delayMs: number): number {
  const elapsed = Math.max(0, Date.now() - entry.lastSyncFinishedAtMs)
  const gapRemaining = entry.lastSyncFinishedAtMs > 0 ? WATCH_FOLLOWUP_GAP_MS - elapsed : 0
  return Math.max(delayMs, gapRemaining)
}

export function takePendingSkillsSyncBatch(entry: BotSkillsWatch): {
  shouldRun: boolean
  changedEntries: Set<string> | undefined
} {
  const changedEntries = entry.dirtyAll ? undefined : new Set(entry.dirtyEntries)
  const shouldRun = entry.dirtyAll || (changedEntries !== undefined && changedEntries.size > 0)
  entry.dirtyAll = false
  entry.dirtyEntries.clear()
  return { shouldRun, changedEntries }
}

export function reconcileLaunchWatchState(args: {
  entry: BotSkillsWatch
  watchBefore: BotSkillsWatch | null
  watchingBefore: boolean
  versionBefore: number
  linked: boolean
  linkIncomplete: boolean
  scheduleSync: (entry: BotSkillsWatch) => void
}): void {
  const {
    entry,
    watchBefore,
    watchingBefore,
    versionBefore,
    linked,
    linkIncomplete,
    scheduleSync
  } = args
  if (
    linked &&
    !linkIncomplete &&
    entry === watchBefore &&
    watchingBefore &&
    entry.mode === 'watching' &&
    entry.eventVersion === versionBefore
  ) {
    entry.dirtyAll = false
    entry.dirtyEntries.clear()
  } else if (!linked || linkIncomplete) {
    markSkillsWatchDirtyAll(entry)
  } else if (entry.eventVersion !== versionBefore) {
    scheduleSync(entry)
  }
}

export function settleSkillsWatchAfterSync(args: {
  entry: BotSkillsWatch
  current: BotSkillsWatch | undefined
  changedEntries: ReadonlySet<string> | undefined
  incomplete: boolean
  hadNewEvents: boolean
  probeWatching: (entry: BotSkillsWatch) => void
  enqueueSync: (entry: BotSkillsWatch) => void
  scheduleSync: (entry: BotSkillsWatch, delayMs: number) => void
}): void {
  const {
    entry,
    current,
    changedEntries,
    incomplete,
    hadNewEvents,
    probeWatching,
    enqueueSync,
    scheduleSync
  } = args
  entry.lastSyncFinishedAtMs = Date.now()
  if (current !== entry) {
    if (current && hasPendingSkillsDirty(current)) {
      scheduleSync(current, WATCH_FOLLOWUP_GAP_MS)
    }
    return
  }
  const flushNow = entry.flushRequested
  entry.flushRequested = false
  if (entry.mode === 'watching') {
    probeWatching(entry)
  }
  if (incomplete) {
    restoreIncompleteSkillsDirty(entry, changedEntries)
  }
  if (flushNow && hasPendingSkillsDirty(entry)) {
    enqueueSync(entry)
  } else if ((!incomplete || hadNewEvents) && hasPendingSkillsDirty(entry)) {
    scheduleSync(entry, WATCH_FOLLOWUP_GAP_MS)
  }
}

export function createBotSkillsWatchStore(deps: {
  isActive: (botId: string) => boolean
  onRemove: (botId: string) => void
}) {
  const watches = new Map<string, BotSkillsWatch>()

  const remove = (botId: string): void => {
    const existing = watches.get(botId)
    if (!existing) {
      return
    }
    existing.generation += 1
    clearSkillsWatchTimers(existing)
    closeNativeSkillsWatcher(existing)
    watches.delete(botId)
    deps.onRemove(botId)
  }

  const touch = (entry: BotSkillsWatch): void => {
    if (watches.get(entry.botId) !== entry) {
      return
    }
    watches.delete(entry.botId)
    watches.set(entry.botId, entry)
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
    }
    entry.idleTimer = setTimeout(() => {
      if (watches.get(entry.botId) !== entry) {
        return
      }
      if (deps.isActive(entry.botId)) {
        touch(entry)
      } else {
        remove(entry.botId)
      }
    }, WATCH_IDLE_CLOSE_MS)
    entry.idleTimer.unref?.()
  }

  const getOrCreate = (botId: string, home: string): BotSkillsWatch => {
    const existing = watches.get(botId)
    if (existing && existing.home === home) {
      touch(existing)
      return existing
    }
    if (existing) {
      remove(botId)
    }
    while (watches.size >= MAX_WATCHED_BOTS) {
      const evictId = [...watches.keys()].find((id) => !deps.isActive(id))
      if (evictId === undefined) {
        break
      }
      remove(evictId)
    }
    const created = createBotSkillsWatchEntry(botId, home)
    watches.set(botId, created)
    touch(created)
    return created
  }

  return {
    get: (botId: string) => watches.get(botId),
    has: (botId: string) => watches.has(botId),
    getOrCreate,
    touch,
    remove,
    clearAll: (): void => {
      for (const botId of watches.keys()) {
        remove(botId)
      }
    }
  }
}
