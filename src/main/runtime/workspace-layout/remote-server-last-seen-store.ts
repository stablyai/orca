// Display-only offline "last seen" tab list for layout.remoteClient.v1 paired servers.
// Persisted debounced and at quit outside profile-state.db; never indexed by TerminalSurfaceIndex or
// WorkspaceLayoutProjection, never carries live pane bindings, never written back to the server,
// and updates incrementally per workspace (O(changed workspaces)).

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import {
  mergeDesktopOverlayIntoSession,
  projectLastSeenWorkspaceSession,
  stripLivePaneBindings
} from './remote-server-last-seen-projection'

export { mergeDesktopOverlayIntoSession, projectLastSeenWorkspaceSession, stripLivePaneBindings }

export const REMOTE_SERVER_LAST_SEEN_FILE_NAME = 'remote-server-last-seen.json'
const LAST_SEEN_VERSION = 1
const DEFAULT_SAVE_DEBOUNCE_MS = 2_000

type PersistedLastSeenEntry = {
  savedAt: number
  workspaces: Record<string, PublishedWorkspaceLayout>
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
        workspaces[wsKey] = stripLivePaneBindings(layout)
      }
    }
    out.set(envId, {
      savedAt:
        typeof entry.savedAt === 'number' && Number.isFinite(entry.savedAt) ? entry.savedAt : 0,
      workspaces
    })
  }
  return out
}

export class RemoteServerLastSeenStore {
  private readonly entries = new Map<string, PersistedLastSeenEntry>()
  private readonly workspaceFingerprints = new Map<string, Map<string, string>>()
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
    this.workspaceFingerprints.clear()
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
        const fingerprints = new Map<string, string>()
        for (const [wsKey, layout] of Object.entries(entry.workspaces)) {
          fingerprints.set(wsKey, JSON.stringify(layout))
        }
        this.workspaceFingerprints.set(envId, fingerprints)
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

  /** Replace the full workspace set for a server; returns workspace keys removed from the previous copy. */
  update(
    environmentId: string,
    workspaces: Readonly<Record<string, PublishedWorkspaceLayout>>
  ): string[] {
    this.mutatedEnvs.add(environmentId)
    let fingerprints = this.workspaceFingerprints.get(environmentId)
    let entry = this.entries.get(environmentId)
    let changed = !entry
    if (!fingerprints) {
      fingerprints = new Map()
      this.workspaceFingerprints.set(environmentId, fingerprints)
    }
    if (!entry) {
      entry = { savedAt: Date.now(), workspaces: {} }
      this.entries.set(environmentId, entry)
    }
    const removedKeys: string[] = []
    for (const existingKey of fingerprints.keys()) {
      if (!(existingKey in workspaces)) {
        fingerprints.delete(existingKey)
        delete entry.workspaces[existingKey]
        removedKeys.push(existingKey)
        changed = true
      }
    }
    for (const [wsKey, rawLayout] of Object.entries(workspaces)) {
      const stripped = stripLivePaneBindings(rawLayout)
      const fp = JSON.stringify(stripped)
      if (fingerprints.get(wsKey) !== fp) {
        fingerprints.set(wsKey, fp)
        entry.workspaces[wsKey] = stripped
        changed = true
      }
    }
    if (changed) {
      entry.savedAt = Date.now()
      this.scheduleSave()
    }
    return removedKeys
  }

  /** Incrementally update only the changed/removed workspaces without touching the rest of the server (S4). */
  updateWorkspacesDelta(
    environmentId: string,
    updated: readonly { readonly key: string; readonly layout: PublishedWorkspaceLayout }[],
    removedKeys: readonly string[]
  ): boolean {
    if (updated.length === 0 && removedKeys.length === 0) {
      return false
    }
    this.mutatedEnvs.add(environmentId)
    let fingerprints = this.workspaceFingerprints.get(environmentId)
    let entry = this.entries.get(environmentId)
    let changed = !entry
    if (!fingerprints) {
      fingerprints = new Map()
      this.workspaceFingerprints.set(environmentId, fingerprints)
    }
    if (!entry) {
      entry = { savedAt: Date.now(), workspaces: {} }
      this.entries.set(environmentId, entry)
    }
    for (const wsKey of removedKeys) {
      if (fingerprints.delete(wsKey) || wsKey in entry.workspaces) {
        delete entry.workspaces[wsKey]
        changed = true
      }
    }
    for (const { key, layout } of updated) {
      const stripped = stripLivePaneBindings(layout)
      const fp = JSON.stringify(stripped)
      if (fingerprints.get(key) !== fp) {
        fingerprints.set(key, fp)
        entry.workspaces[key] = stripped
        changed = true
      }
    }
    if (changed) {
      entry.savedAt = Date.now()
      this.scheduleSave()
    }
    return changed
  }

  remove(environmentId: string): void {
    this.mutatedEnvs.add(environmentId)
    this.workspaceFingerprints.delete(environmentId)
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
