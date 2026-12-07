import { app } from 'electron'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { isChromeExtensionId } from '../../../../shared/browser/extensions/browser-extension-url'
import type { InstalledBrowserExtension } from '../../../../shared/browser/extensions/browser-extension-types'

const INSTALLED_FILE_NAME = 'installed.json'
const REMOVALS_FILE_NAME = 'uninstalled.json'
const TRANSIENT_READ_BACKOFF_MS = 1_000
const UNREADABLE_LIST_ERROR =
  'The installed browser extension list could not be read; refusing to overwrite it. Restart Orca and try again.'

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

const installedExtensionSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().refine(isChromeExtensionId),
    name: z.string(),
    version: z.string(),
    path: z.string(),
    source: z.enum(['webstore', 'unpacked']),
    iconPath: z.string().nullable(),
    permissions: z.array(z.string()),
    hostPermissions: z.array(z.string()),
    optionsPage: z.string().nullable(),
    installTime: z.number().int().nonnegative().optional()
  })
)

/**
 * The installed list, shared by every local browser profile. Store installs live under
 * `<root>/<id>/<version>/`; unpacked extensions are referenced where the user keeps them and
 * loaded from Orca's copy under `<root>/unpacked/`.
 */
type LoadedInstallList = {
  entries: Map<string, InstalledBrowserExtension>
  /** False when rows were skipped as unparseable; such a list must never be written back or swept against. */
  complete: boolean
}

type DegradedInstallCache = {
  signature: string | null
  loaded: LoadedInstallList | null
  /** Null when degradation is tied to the file's stat signature; timestamp for transient I/O faults. */
  expiresAt: number | null
}

export class BrowserExtensionInstallStore {
  private cache: LoadedInstallList | null = null
  private degradedCache: DegradedInstallCache | null = null
  private removals: Map<string, number> | null = null

  constructor(private readonly rootDirectory: string) {}

  get root(): string {
    return this.rootDirectory
  }

  /** Where a store install of this version unpacks. */
  installDirectory(extensionId: string, version: string): string {
    if (!isChromeExtensionId(extensionId) || !/^[\d.]+$/.test(version)) {
      throw new Error('Invalid extension id or version')
    }
    return join(this.rootDirectory, extensionId, version)
  }

  /** Orca's copy of an unpacked folder, stable per folder so its id survives restarts. */
  unpackedCopyDirectory(sourceDirectory: string): string {
    const digest = createHash('sha256').update(resolve(sourceDirectory)).digest('hex')
    return join(this.rootDirectory, 'unpacked', digest.slice(0, 32))
  }

  /** Valid rows load even when invalid siblings were skipped; skipped rows only block writes and sweeps. */
  list(): InstalledBrowserExtension[] {
    return [...(this.load()?.entries.values() ?? [])]
  }

  /** Null when installed.json exists but cannot be fully read; cleanup callers must skip when null. */
  listIfReadable(): InstalledBrowserExtension[] | null {
    const loaded = this.load()
    return loaded?.complete ? [...loaded.entries.values()] : null
  }

  get(extensionId: string): InstalledBrowserExtension | null {
    return this.load()?.entries.get(extensionId) ?? null
  }

  /** Fails closed when installed.json exists but cannot be read, before mutating folders or state. */
  getForWrite(extensionId: string): InstalledBrowserExtension | null {
    return this.loadForWrite().get(extensionId) ?? null
  }

  /** Monotonic uninstall markers survive reinstall and are shared by every Orca profile. */
  removalGenerations(): ReadonlyMap<string, number> {
    return new Map(this.loadRemovals())
  }

  removalGeneration(extensionId: string): number {
    return this.loadRemovals().get(extensionId) ?? 0
  }

  private loadRemovals(): Map<string, number> {
    if (!this.removals) {
      const entries = new Map<string, number>()
      try {
        const raw: unknown = JSON.parse(
          readFileSync(join(this.rootDirectory, REMOVALS_FILE_NAME), 'utf8')
        )
        const parsed = z
          .record(z.string().refine(isChromeExtensionId), z.number().int().positive())
          .parse(raw)
        for (const [id, generation] of Object.entries(parsed)) {
          entries.set(id, generation)
        }
      } catch (error) {
        if (!isMissingFileError(error)) {
          throw error
        }
      }
      this.removals = entries
    }
    return this.removals
  }

  save(extension: InstalledBrowserExtension, updated = false): InstalledBrowserExtension {
    const entries = new Map(this.loadForWrite())
    const previous = entries.get(extension.id)
    const latest = Math.max(0, ...[...entries.values()].map((entry) => entry.installTime ?? 0))
    const installTime = updated
      ? Math.max(Date.now(), latest + 1)
      : (extension.installTime ??
        (!previous || previous.version !== extension.version
          ? Math.max(Date.now(), latest + 1)
          : (previous.installTime ?? 0)))
    const installed = installedExtensionSchema.parse({ ...extension, installTime })
    entries.set(extension.id, installed)
    this.persist(entries)
    this.cache = { entries, complete: true }
    this.degradedCache = null
    return installed
  }

  /** Forgets the extension and deletes the folders Orca owns (never the user's unpacked folder). */
  async remove(extensionId: string): Promise<InstalledBrowserExtension | null> {
    const entries = new Map(this.loadForWrite())
    const existing = entries.get(extensionId)
    if (!existing) {
      return null
    }
    const removals = new Map(this.removalGenerations())
    removals.set(extensionId, (removals.get(extensionId) ?? 0) + 1)
    this.writeJsonAtomically(
      join(this.rootDirectory, REMOVALS_FILE_NAME),
      JSON.stringify(Object.fromEntries(removals))
    )
    this.removals = removals
    entries.delete(extensionId)
    this.persist(entries)
    this.cache = { entries, complete: true }
    this.degradedCache = null
    const ownedDirectory =
      existing.source === 'webstore'
        ? join(this.rootDirectory, extensionId)
        : this.unpackedCopyDirectory(existing.path)
    const rel = relative(resolve(this.rootDirectory), resolve(ownedDirectory))
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      await rm(ownedDirectory, { recursive: true, force: true, maxRetries: 3 })
    }
    return existing
  }

  private readFileSignature(path: string): string | null {
    try {
      const stat = statSync(path)
      return `${stat.isFile() ? 'f' : 'o'}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
    } catch (error) {
      return isMissingFileError(error) ? 'enoent' : null
    }
  }

  private memoizeDegraded(
    signature: string | null,
    loaded: LoadedInstallList | null,
    transient: boolean
  ): LoadedInstallList | null {
    const expiresAt = transient || !signature ? Date.now() + TRANSIENT_READ_BACKOFF_MS : null
    this.degradedCache = { signature, loaded, expiresAt }
    return loaded
  }

  /** Null means installed.json exists but could not be read or parsed as a list; never treated as empty. */
  private load(bypassTransientBackoff = false): LoadedInstallList | null {
    if (this.cache) {
      return this.cache
    }
    const installedPath = join(this.rootDirectory, INSTALLED_FILE_NAME)
    const signature = this.readFileSignature(installedPath)
    if (this.degradedCache) {
      const matchesSignature = signature !== null && signature === this.degradedCache.signature
      if (
        this.degradedCache.expiresAt === null
          ? matchesSignature
          : !bypassTransientBackoff &&
            Date.now() < this.degradedCache.expiresAt &&
            (this.degradedCache.signature === null || matchesSignature)
      ) {
        return this.degradedCache.loaded
      }
      this.degradedCache = null
    }
    let text: string
    try {
      text = readFileSync(installedPath, 'utf8')
    } catch (error) {
      if (isMissingFileError(error)) {
        const empty = { entries: new Map<string, InstalledBrowserExtension>(), complete: true }
        this.cache = empty
        return empty
      }
      return this.memoizeDegraded(signature, null, !signature?.startsWith('o:'))
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return this.memoizeDegraded(signature, null, false)
    }
    if (!Array.isArray(raw)) {
      return this.memoizeDegraded(signature, null, false)
    }
    const entries = new Map<string, InstalledBrowserExtension>()
    let complete = true
    for (const candidate of raw) {
      const parsed = installedExtensionSchema.safeParse(candidate)
      if (!parsed.success) {
        // A row from a newer build or corrupt record still loads its valid siblings; `complete`
        // stays false so writes and sweeps fail closed instead of dropping the skipped row.
        complete = false
        continue
      }
      entries.set(parsed.data.id, parsed.data)
    }
    // Legacy list order was install order; persist it once so all profiles use the same precedence.
    let legacyTime = 0
    let migrated = false
    for (const [id, entry] of entries) {
      legacyTime = Math.max(legacyTime + 1, entry.installTime ?? 0)
      if (entry.installTime === undefined) {
        entries.set(id, { ...entry, installTime: legacyTime })
        migrated = true
      }
    }
    if (migrated && complete) {
      try {
        this.persist(entries)
      } catch {
        return this.memoizeDegraded(signature, null, true)
      }
    }
    const loaded = { entries, complete }
    if (complete) {
      this.cache = loaded
      return loaded
    }
    return this.memoizeDegraded(signature, loaded, false)
  }

  /** Writes replace the whole list, so they require a list that was completely read. */
  private loadForWrite(): Map<string, InstalledBrowserExtension> {
    const loaded = this.load(true)
    if (!loaded?.complete) {
      throw new Error(UNREADABLE_LIST_ERROR)
    }
    return loaded.entries
  }

  private persist(entries: Map<string, InstalledBrowserExtension>): void {
    this.writeJsonAtomically(
      join(this.rootDirectory, INSTALLED_FILE_NAME),
      JSON.stringify([...entries.values()], null, 2)
    )
  }

  // Why: write-temp-then-rename so a crash mid-write cannot corrupt the file.
  private writeJsonAtomically(target: string, content: string): void {
    mkdirSync(this.rootDirectory, { recursive: true })
    writeFileSync(`${target}.tmp`, content)
    renameSync(`${target}.tmp`, target)
  }
}

let installStore: BrowserExtensionInstallStore | null = null

export function getBrowserExtensionInstallStore(): BrowserExtensionInstallStore {
  installStore ??= new BrowserExtensionInstallStore(
    join(app.getPath('userData'), 'browser-extensions')
  )
  return installStore
}
