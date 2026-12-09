// Display-only offline "last seen" tab list for layout.remoteClient.v1 paired servers.
// Persisted debounced and at quit outside profile-state.db; never indexed by TerminalSurfaceIndex or
// WorkspaceLayoutProjection, never written back to the server, and replaced on live reconnect.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'

export { projectLastSeenWorkspaceSession } from './remote-server-last-seen-projection'

export const REMOTE_SERVER_LAST_SEEN_FILE_NAME = 'remote-server-last-seen.json'
const LAST_SEEN_VERSION = 1
const DEFAULT_SAVE_DEBOUNCE_MS = 2_000

type PersistedLastSeenEntry = {
  readonly savedAt: number
  readonly workspaces: Record<string, PublishedWorkspaceLayout>
  readonly desktopOverlay?: PureClientDesktopOverlay
}

type PersistedLastSeenFile = {
  readonly version: typeof LAST_SEEN_VERSION
  readonly servers: Record<string, PersistedLastSeenEntry>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPublishedLayoutLike(value: unknown): value is PublishedWorkspaceLayout {
  return (
    isPlainRecord(value) &&
    typeof value.worktreeId === 'string' &&
    Array.isArray(value.groups) &&
    Array.isArray(value.tabs) &&
    Array.isArray(value.editorFiles) &&
    Array.isArray(value.browserTabs)
  )
}

function parsePersistedFile(raw: unknown): Map<string, PersistedLastSeenEntry> {
  const out = new Map<string, PersistedLastSeenEntry>()
  if (!isPlainRecord(raw) || raw.version !== LAST_SEEN_VERSION || !isPlainRecord(raw.servers)) {
    return out
  }
  for (const [envId, entry] of Object.entries(raw.servers)) {
    if (!envId || !isPlainRecord(entry) || !isPlainRecord(entry.workspaces)) {
      continue
    }
    const workspaces: Record<string, PublishedWorkspaceLayout> = {}
    for (const [wsKey, layout] of Object.entries(entry.workspaces)) {
      if (wsKey && isPublishedLayoutLike(layout)) {
        workspaces[wsKey] = layout
      }
    }
    const desktopOverlay = isPlainRecord(entry.desktopOverlay)
      ? {
          ...(isPlainRecord(entry.desktopOverlay.browserPagesByWorkspace)
            ? {
                // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated plain object from own persisted JSON file.
                browserPagesByWorkspace: entry.desktopOverlay
                  .browserPagesByWorkspace as PureClientDesktopOverlay['browserPagesByWorkspace']
              }
            : {}),
          ...(isPlainRecord(entry.desktopOverlay.openFilesWithDrafts)
            ? {
                // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated plain object from own persisted JSON file.
                openFilesWithDrafts: entry.desktopOverlay
                  .openFilesWithDrafts as PureClientDesktopOverlay['openFilesWithDrafts']
              }
            : {})
        }
      : undefined
    out.set(envId, {
      savedAt:
        typeof entry.savedAt === 'number' && Number.isFinite(entry.savedAt) ? entry.savedAt : 0,
      workspaces,
      ...(desktopOverlay && Object.keys(desktopOverlay).length > 0 ? { desktopOverlay } : {})
    })
  }
  return out
}

export class RemoteServerLastSeenStore {
  private readonly entries = new Map<string, PersistedLastSeenEntry>()
  private readonly fingerprintByEnv = new Map<string, string>()
  private readonly overlayFingerprintByEnv = new Map<string, string>()
  private readonly mutatedEnvs = new Set<string>()
  private writer: AtomicSnapshotWriter | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private loadPromise: Promise<void> = Promise.resolve()
  private loadGeneration = 0
  private dirty = false

  constructor(private readonly debounceMs = DEFAULT_SAVE_DEBOUNCE_MS) {}

  initialize(
    profileDirectory: string,
    onLoaded?: (environmentIds: readonly string[]) => void
  ): void {
    const filePath = join(profileDirectory, REMOTE_SERVER_LAST_SEEN_FILE_NAME)
    this.writer = new AtomicSnapshotWriter(() => filePath, { skipUnchanged: true })
    this.loadGeneration += 1
    const generation = this.loadGeneration
    this.entries.clear()
    this.fingerprintByEnv.clear()
    this.overlayFingerprintByEnv.clear()
    this.mutatedEnvs.clear()
    this.dirty = false
    this.loadPromise = this.loadFromDisk(filePath, generation, onLoaded)
  }

  ready(): Promise<void> {
    return this.loadPromise
  }

  private async loadFromDisk(
    filePath: string,
    generation: number,
    onLoaded?: (environmentIds: readonly string[]) => void
  ): Promise<void> {
    try {
      const raw = await readFile(filePath, 'utf8')
      if (generation !== this.loadGeneration) {
        return
      }
      const parsed = parsePersistedFile(JSON.parse(raw))
      const loadedEnvIds: string[] = []
      let removedBeforeLoad = false
      for (const [envId, entry] of parsed) {
        if (this.mutatedEnvs.has(envId)) {
          if (!this.entries.has(envId)) {
            removedBeforeLoad = true
          }
          continue
        }
        this.entries.set(envId, entry)
        this.fingerprintByEnv.set(envId, JSON.stringify(entry.workspaces))
        if (entry.desktopOverlay) {
          this.overlayFingerprintByEnv.set(envId, JSON.stringify(entry.desktopOverlay))
        }
        loadedEnvIds.push(envId)
      }
      if (removedBeforeLoad) {
        this.scheduleSave()
      }
      if (loadedEnvIds.length > 0) {
        onLoaded?.(loadedEnvIds)
      }
    } catch {
      // Missing or unreadable last-seen file starts empty; next live snapshot repopulates it.
    }
  }

  has(environmentId: string): boolean {
    return this.entries.has(environmentId)
  }

  listEnvironmentIds(): string[] {
    return [...this.entries.keys()]
  }

  get(environmentId: string): Readonly<Record<string, PublishedWorkspaceLayout>> | null {
    return this.entries.get(environmentId)?.workspaces ?? null
  }

  getDesktopOverlay(environmentId: string): PureClientDesktopOverlay | null {
    return this.entries.get(environmentId)?.desktopOverlay ?? null
  }

  update(
    environmentId: string,
    workspaces: Readonly<Record<string, PublishedWorkspaceLayout>>
  ): void {
    this.mutatedEnvs.add(environmentId)
    const fingerprint = JSON.stringify(workspaces)
    if (this.fingerprintByEnv.get(environmentId) === fingerprint) {
      return
    }
    const existingOverlay = this.entries.get(environmentId)?.desktopOverlay
    this.fingerprintByEnv.set(environmentId, fingerprint)
    this.entries.set(environmentId, {
      savedAt: Date.now(),
      workspaces: { ...workspaces },
      ...(existingOverlay ? { desktopOverlay: existingOverlay } : {})
    })
    this.scheduleSave()
  }

  updateDesktopOverlay(environmentId: string, overlay: PureClientDesktopOverlay): void {
    this.mutatedEnvs.add(environmentId)
    const hasPages = Boolean(
      overlay.browserPagesByWorkspace && Object.keys(overlay.browserPagesByWorkspace).length > 0
    )
    const hasDrafts = Boolean(
      overlay.openFilesWithDrafts && Object.keys(overlay.openFilesWithDrafts).length > 0
    )
    const normalized: PureClientDesktopOverlay | undefined =
      hasPages || hasDrafts
        ? {
            ...(hasPages ? { browserPagesByWorkspace: overlay.browserPagesByWorkspace } : {}),
            ...(hasDrafts ? { openFilesWithDrafts: overlay.openFilesWithDrafts } : {})
          }
        : undefined
    const fingerprint = normalized ? JSON.stringify(normalized) : ''
    if ((this.overlayFingerprintByEnv.get(environmentId) ?? '') === fingerprint) {
      return
    }
    const existing = this.entries.get(environmentId)
    if (!existing && !normalized) {
      return
    }
    this.overlayFingerprintByEnv.set(environmentId, fingerprint)
    this.entries.set(environmentId, {
      savedAt: Date.now(),
      workspaces: existing?.workspaces ?? {},
      ...(normalized ? { desktopOverlay: normalized } : {})
    })
    this.scheduleSave()
  }

  remove(environmentId: string): void {
    this.mutatedEnvs.add(environmentId)
    this.fingerprintByEnv.delete(environmentId)
    this.overlayFingerprintByEnv.delete(environmentId)
    if (this.entries.delete(environmentId)) {
      this.scheduleSave()
    }
  }

  flushSync(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (!this.dirty || !this.writer) {
      return
    }
    this.dirty = false
    this.writer.writeSync(() => this.serialize())
  }

  dispose(): void {
    this.loadGeneration += 1
    this.flushSync()
  }

  private scheduleSave(): void {
    this.dirty = true
    if (!this.writer || this.saveTimer) {
      return
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      if (!this.dirty || !this.writer) {
        return
      }
      this.dirty = false
      void this.writer.write(() => this.serialize()).catch(() => {})
    }, this.debounceMs)
    this.saveTimer.unref?.()
  }

  private serialize(): string {
    const file: PersistedLastSeenFile = {
      version: LAST_SEEN_VERSION,
      servers: Object.fromEntries(this.entries)
    }
    return JSON.stringify(file)
  }
}
