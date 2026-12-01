import { app } from 'electron'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { isChromeExtensionId } from '../../../../shared/browser/extensions/browser-extension-url'
import type { InstalledBrowserExtension } from '../../../../shared/browser/extensions/browser-extension-types'
import { CoalescingFileWriter } from '../../../filesystem/coalescing-file-writer'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurable
} from '../../../filesystem/durable-file-write'

const INSTALLED_FILE_NAME = 'installed.json'
const REMOVALS_FILE_NAME = 'uninstalled.json'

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
export class BrowserExtensionInstallStore {
  private cache: Map<string, InstalledBrowserExtension> | null = null
  private removals: Map<string, number> | null = null
  private preloading: Promise<void> | null = null
  private removalsWriteChain: Promise<void> = Promise.resolve()
  private readonly writer = new CoalescingFileWriter<string>((payload) => this.commit(payload), {
    maxRetries: 0
  })
  private staleTempsSwept = false
  private closed = false

  constructor(private readonly rootDirectory: string) {}

  /** Preloads installed and uninstalled records asynchronously so later reads stay off disk. */
  preload(): Promise<void> {
    if (this.cache && this.removals) {
      return Promise.resolve()
    }
    this.preloading ??= Promise.all([this.loadAsync(), this.loadRemovalsAsync()])
      .then(() => {})
      .finally(() => {
        this.preloading = null
      })
    return this.preloading
  }

  private async loadAsync(): Promise<Map<string, InstalledBrowserExtension>> {
    if (this.cache) {
      return this.cache
    }
    let text: string | null = null
    try {
      text = await readFile(join(this.rootDirectory, INSTALLED_FILE_NAME), 'utf8')
    } catch {
      // Missing or unreadable list: start empty.
    }
    return this.cache ?? this.hydrateInstalled(text)
  }

  private async loadRemovalsAsync(): Promise<Map<string, number>> {
    if (this.removals) {
      return this.removals
    }
    let text: string | null = null
    try {
      text = await readFile(join(this.rootDirectory, REMOVALS_FILE_NAME), 'utf8')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    return this.removals ?? this.hydrateRemovals(text)
  }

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

  list(): InstalledBrowserExtension[] {
    return [...this.load().values()]
  }

  get(extensionId: string): InstalledBrowserExtension | null {
    return this.load().get(extensionId) ?? null
  }

  /** Monotonic uninstall markers survive reinstall and are shared by every Orca profile. */
  removalGenerations(): ReadonlyMap<string, number> {
    return new Map(this.loadRemovals())
  }

  removalGeneration(extensionId: string): number {
    return this.loadRemovals().get(extensionId) ?? 0
  }

  private hydrateRemovals(text: string | null): Map<string, number> {
    const entries = new Map<string, number>()
    if (text !== null) {
      const raw: unknown = JSON.parse(text)
      const parsed = z
        .record(z.string().refine(isChromeExtensionId), z.number().int().positive())
        .parse(raw)
      for (const [id, generation] of Object.entries(parsed)) {
        entries.set(id, generation)
      }
    }
    this.removals = entries
    return entries
  }

  private loadRemovals(): Map<string, number> {
    if (!this.removals) {
      let text: string | null = null
      try {
        text = readFileSync(join(this.rootDirectory, REMOVALS_FILE_NAME), 'utf8')
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error
        }
      }
      return this.hydrateRemovals(text)
    }
    return this.removals
  }

  save(extension: InstalledBrowserExtension, updated = false): InstalledBrowserExtension {
    const entries = this.load()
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
    return installed
  }

  /** Forgets the extension and deletes the folders Orca owns (never the user's unpacked folder). */
  async remove(extensionId: string): Promise<InstalledBrowserExtension | null> {
    await this.preload()
    const entries = this.load()
    const existing = entries.get(extensionId)
    if (!existing) {
      return null
    }
    await this.recordRemovalGeneration(extensionId)
    entries.delete(extensionId)
    this.persist(entries)
    await this.flush()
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

  private recordRemovalGeneration(extensionId: string): Promise<void> {
    const next = this.removalsWriteChain
      .catch(() => {})
      .then(async () => {
        const removals = new Map(this.removalGenerations())
        removals.set(extensionId, (removals.get(extensionId) ?? 0) + 1)
        await mkdir(this.rootDirectory, { recursive: true })
        const removalTarget = join(this.rootDirectory, REMOVALS_FILE_NAME)
        await writeFileDurable(
          durableWriteTempPath(removalTarget),
          removalTarget,
          JSON.stringify(Object.fromEntries(removals))
        )
        this.removals = removals
      })
    this.removalsWriteChain = next
    return next
  }

  async flush(): Promise<void> {
    if (!(await this.writer.landed())) {
      throw new Error('Could not save installed browser extensions')
    }
  }

  close(): Promise<void> {
    this.closed = true
    return this.writer.settled()
  }

  private hydrateInstalled(text: string | null): Map<string, InstalledBrowserExtension> {
    const entries = new Map<string, InstalledBrowserExtension>()
    if (text !== null) {
      try {
        const raw: unknown = JSON.parse(text)
        for (const candidate of Array.isArray(raw) ? raw : []) {
          const parsed = installedExtensionSchema.safeParse(candidate)
          if (parsed.success) {
            entries.set(parsed.data.id, parsed.data)
          }
        }
      } catch {
        // Missing or unreadable list: start empty.
      }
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
    if (migrated) {
      this.persist(entries)
    }
    this.cache = entries
    return entries
  }

  private load(): Map<string, InstalledBrowserExtension> {
    if (this.cache) {
      return this.cache
    }
    let text: string | null = null
    try {
      text = readFileSync(join(this.rootDirectory, INSTALLED_FILE_NAME), 'utf8')
    } catch {
      // Missing or unreadable list: start empty.
    }
    return this.hydrateInstalled(text)
  }

  // Why: write-temp-then-rename off the main thread so a crash mid-write cannot corrupt the list.
  private persist(entries: Map<string, InstalledBrowserExtension>): void {
    if (this.closed) {
      return
    }
    this.writer.save(JSON.stringify([...entries.values()], null, 2))
  }

  private async commit(payload: string): Promise<boolean> {
    const target = join(this.rootDirectory, INSTALLED_FILE_NAME)
    try {
      await mkdir(this.rootDirectory, { recursive: true })
      if (!this.staleTempsSwept) {
        this.staleTempsSwept = true
        await removeStaleDurableWriteTempFiles(target)
      }
      await writeFileDurable(durableWriteTempPath(target), target, payload)
      return true
    } catch (error) {
      console.warn('[browser-extensions] Could not save installed extensions:', error)
      return false
    }
  }
}

let installStore: BrowserExtensionInstallStore | null = null
let quitClosing = false

export function getBrowserExtensionInstallStore(): BrowserExtensionInstallStore {
  if (!installStore) {
    installStore = new BrowserExtensionInstallStore(
      join(app.getPath('userData'), 'browser-extensions')
    )
    if (quitClosing) {
      void installStore.close()
    }
  }
  return installStore
}

/** Final save on quit; never rejects. */
export function closeBrowserExtensionInstallStore(): Promise<void> {
  quitClosing = true
  return installStore?.close() ?? Promise.resolve()
}
