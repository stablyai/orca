import { app, type Session } from 'electron'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { localBrowserProfileIdForSession } from '../../sessions/profiles/browser-session-local-profile'
import { localSshBrowserPartitionForSession } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { browserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-runtime'

/** The cookie jar a page uses, as far as the suggestion's memory is concerned. */
export type SignInImportJar = {
  /** The jar's own partition: "not now" and "imported" quiet only this jar. */
  partition: string
  /** "Don't ask" is remembered per browser profile; a paired server's other profiles by jar. */
  declineKey: string
}

const FILE_NAME = 'browser-sign-in-import-memory.json'
const MAX_SITES_PER_KEY = 500
const MAX_IMPORTED_SITES_PER_PARTITION = 2000
const MAX_STORED_KEYS = 200

type MemoryState = {
  declined: Record<string, string[]>
  /** Per partition: site name -> import timestamp in ms. */
  imported: Record<string, Record<string, number>>
}

type MemoryMutation = (state: MemoryState) => MemoryState | null
type ImportRecordedListener = (partition: string, sites: readonly string[], at: number) => void

const EMPTY_STATE: MemoryState = { declined: {}, imported: {} }

let filePath: string | null = null
let loaded: Promise<MemoryState> | null = null
let dirty = false
// Each change reads the previous one's result, so overlapping writes can't drop one.
let changes: Promise<unknown> = Promise.resolve()
let onImportRecorded: ImportRecordedListener | null = null
const pendingMutations: MemoryMutation[] = []
const clearEpochByPartition = new Map<string, number>()
const quietUntilRestart = new Set<string>()

const storePath = (): string => filePath ?? join(app.getPath('userData'), FILE_NAME)
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

function parse(raw: string): MemoryState {
  const parsed: unknown = JSON.parse(raw)
  if (!isObject(parsed)) {
    return EMPTY_STATE
  }
  const declined: Record<string, string[]> = {}
  for (const [key, sites] of Object.entries(isObject(parsed.declined) ? parsed.declined : {})) {
    if (Array.isArray(sites)) {
      declined[key] = sites.filter((site): site is string => typeof site === 'string')
    }
  }
  const imported: Record<string, Record<string, number>> = {}
  for (const [part, rawSites] of Object.entries(isObject(parsed.imported) ? parsed.imported : {})) {
    if (isObject(rawSites)) {
      const entries = Object.entries(rawSites).filter(
        (e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1])
      )
      if (entries.length > 0) {
        imported[part] = Object.fromEntries(entries)
      }
    }
  }
  return { declined, imported }
}

function replayPending(state: MemoryState): MemoryState {
  let next = state
  let changed = false
  for (const mutate of pendingMutations.splice(0)) {
    const updated = mutate(next)
    if (updated) {
      next = updated
      changed = true
    }
  }
  if (changed) {
    dirty = true
    void change(() => null)
  }
  return next
}

function load(path: string): Promise<MemoryState> {
  if (!loaded) {
    const attempt: Promise<MemoryState> = readFile(path, 'utf-8')
      .then(parse)
      .catch((error: unknown): MemoryState => {
        // Missing or corrupt file means empty state; transient I/O errors must not overwrite it.
        const code = isObject(error) ? error.code : null
        if (code === 'ENOENT' || error instanceof SyntaxError) {
          return EMPTY_STATE
        }
        if (loaded === attempt) {
          loaded = null
        }
        throw error
      })
      .then((state) =>
        loaded === attempt && pendingMutations.length > 0 ? replayPending(state) : state
      )
    loaded = attempt
  }
  return loaded
}

const capRecordKeys = <T>(record: Record<string, T>): Record<string, T> => {
  const entries = Object.entries(record)
  return entries.length > MAX_STORED_KEYS
    ? Object.fromEntries(entries.slice(-MAX_STORED_KEYS))
    : record
}

function change(apply: MemoryMutation): Promise<void> {
  const expectedPath = storePath()
  const run = changes.then(async () => {
    if (storePath() !== expectedPath) {
      return
    }
    let current: MemoryState
    try {
      current = await load(expectedPath)
    } catch {
      if (storePath() === expectedPath && pendingMutations.length < MAX_STORED_KEYS) {
        pendingMutations.push(apply)
      }
      return
    }
    if (storePath() !== expectedPath) {
      return
    }
    const next = apply(current)
    if (!next && !dirty) {
      return
    }
    const target = next ?? current
    const bounded: MemoryState = {
      declined: capRecordKeys(target.declined),
      imported: capRecordKeys(target.imported)
    }
    // Keep the active state updated immediately so a failed save can't resurrect stale history.
    loaded = Promise.resolve(bounded)
    try {
      await mkdir(dirname(expectedPath), { recursive: true })
      await writeFileDurable(
        durableWriteTempPath(expectedPath),
        expectedPath,
        JSON.stringify(bounded)
      )
      if (storePath() === expectedPath) {
        dirty = false
      }
    } catch (error) {
      if (storePath() === expectedPath) {
        dirty = true
      }
      console.warn('[browser-sign-in-import] Could not save memory:', error)
    }
  })
  changes = run.catch(() => {})
  return run
}

export function configureBrowserSignInImportMemory(profileDirectory: string): void {
  filePath = join(profileDirectory, FILE_NAME)
  loaded = null
  dirty = false
  pendingMutations.length = 0
  clearEpochByPartition.clear()
  quietUntilRestart.clear()
}

export const setSignInCookieImportListener = (listener: ImportRecordedListener | null): void => {
  onImportRecorded = listener
}

export const signInImportClearEpoch = (partition: string): number =>
  clearEpochByPartition.get(partition) ?? 0

function omitKey<T>(record: Record<string, T>, key: string | undefined): Record<string, T> {
  return key !== undefined && Object.hasOwn(record, key)
    ? Object.fromEntries(Object.entries(record).filter(([k]) => k !== key))
    : record
}

function forgetEntries(partition: string | undefined, declineKey: string | undefined): void {
  if (partition) {
    clearEpochByPartition.set(partition, signInImportClearEpoch(partition) + 1)
    for (const key of quietUntilRestart) {
      if (key.startsWith(`${partition}\u0000`)) {
        quietUntilRestart.delete(key)
      }
    }
  }
  void change((state) => {
    const declined = omitKey(state.declined, declineKey)
    const imported = omitKey(state.imported, partition)
    return declined === state.declined && imported === state.imported
      ? null
      : { declined, imported }
  })
}

export const forgetBrowserSignInImportMemory = (profileId: string): void =>
  forgetEntries(browserSessionRegistry.getProfile(profileId)?.partition, profileId)
export const forgetSignInImportPartition = (partition: string, includeDeclined = false): void =>
  forgetEntries(partition, includeDeclined ? `route:${partition}` : undefined)

export const forgetSignInImportSession = (session: Session): void => {
  const partition = signInImportJarForSession(session)?.partition
  if (partition) {
    forgetEntries(partition, undefined)
  }
}

export function recordSignInCookieImport(
  partition: string,
  sites: readonly string[],
  at: number = Date.now(),
  clearEpoch?: number
): void {
  if (
    !sites.length ||
    (clearEpoch !== undefined && signInImportClearEpoch(partition) !== clearEpoch)
  ) {
    return
  }
  onImportRecorded?.(partition, sites, at)
  void change((state) => {
    const next: Record<string, number> = { ...own(state.imported, partition) }
    for (const site of sites) {
      next[site] = Math.max(own(next, site) ?? 0, at)
    }
    const entries = Object.entries(next)
    const bounded =
      entries.length > MAX_IMPORTED_SITES_PER_PARTITION
        ? Object.fromEntries(
            entries.sort(([, a], [, b]) => b - a).slice(0, MAX_IMPORTED_SITES_PER_PARTITION)
          )
        : next
    return { declined: state.declined, imported: { ...state.imported, [partition]: bounded } }
  })
}

export async function lastSignInCookieImportAt(
  partition: string,
  site: string
): Promise<number | null> {
  // Wait for any queued clear or import write so a reload right after a clear sees the reset.
  await changes
  const state = await load(storePath()).catch((): MemoryState => EMPTY_STATE)
  const times = own(state.imported, partition)
  return times ? (own(times, site) ?? null) : null
}

export function signInImportJarForSession(session: Session): SignInImportJar | null {
  const ownProfileId = browserSessionRegistry.profileIdForSession(session)
  const ownProfile = ownProfileId ? browserSessionRegistry.getProfile(ownProfileId) : null
  if (ownProfileId && ownProfile) {
    return { partition: ownProfile.partition, declineKey: ownProfileId }
  }
  const routedProfileId = localBrowserProfileIdForSession(session)
  const sshPartition = localSshBrowserPartitionForSession(session)
  if (sshPartition && routedProfileId) {
    return { partition: sshPartition, declineKey: routedProfileId }
  }
  const routePartition = browserRouteSessionRegistry.getPartitionForSession(session)
  if (routePartition) {
    return { partition: routePartition, declineKey: routedProfileId ?? `route:${routePartition}` }
  }
  return null
}

export async function isSignInImportQuiet(jar: SignInImportJar, site: string): Promise<boolean> {
  const sessionKey = `${jar.partition}\u0000${site}`
  if (quietUntilRestart.has(sessionKey)) {
    return true
  }
  await changes
  if (quietUntilRestart.has(sessionKey)) {
    return true
  }
  try {
    const { declined } = await load(storePath())
    return (
      quietUntilRestart.has(sessionKey) || Boolean(own(declined, jar.declineKey)?.includes(site))
    )
  } catch {
    // Fail quiet on a transient read error so we don't ignore a person's "Don't ask" choice.
    return true
  }
}

export function quietSignInImport(jar: SignInImportJar, site: string, remember: boolean): void {
  quietUntilRestart.add(`${jar.partition}\u0000${site}`)
  if (remember) {
    void change((state) => {
      const sites = own(state.declined, jar.declineKey) ?? []
      if (sites.includes(site)) {
        return null
      }
      return {
        declined: {
          ...state.declined,
          [jar.declineKey]: [...sites, site].slice(-MAX_SITES_PER_KEY)
        },
        imported: state.imported
      }
    })
  }
}
