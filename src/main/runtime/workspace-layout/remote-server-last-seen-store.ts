// Display-only offline "last seen" tab list for layout.remoteClient.v1 paired servers.
// Persisted debounced and at quit outside profile-state.db; never indexed by TerminalSurfaceIndex or
// WorkspaceLayoutProjection, never written back to the server, and replaced on live reconnect.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'

export { projectLastSeenWorkspaceSession } from './remote-server-last-seen-projection'

export const REMOTE_SERVER_LAST_SEEN_FILE_NAME = 'remote-server-last-seen.json'
const LAST_SEEN_VERSION = 1
const DEFAULT_SAVE_DEBOUNCE_MS = 2_000

type PersistedLastSeenEntry = {
  readonly savedAt: number
  readonly workspaces: Record<string, PublishedWorkspaceLayout>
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
  private readonly fingerprintByEnv = new Map<string, string>()
  private writer: AtomicSnapshotWriter | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false

  constructor(private readonly debounceMs = DEFAULT_SAVE_DEBOUNCE_MS) {}

  initialize(profileDirectory: string): void {
    const filePath = join(profileDirectory, REMOTE_SERVER_LAST_SEEN_FILE_NAME)
    this.writer = new AtomicSnapshotWriter(() => filePath, { skipUnchanged: true })
    this.entries.clear()
    this.fingerprintByEnv.clear()
    try {
      const raw = readFileSync(filePath, 'utf8')
      const parsed = parsePersistedFile(JSON.parse(raw))
      for (const [envId, entry] of parsed) {
        this.entries.set(envId, entry)
        this.fingerprintByEnv.set(envId, JSON.stringify(entry.workspaces))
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

  update(
    environmentId: string,
    workspaces: Readonly<Record<string, PublishedWorkspaceLayout>>
  ): void {
    const fingerprint = JSON.stringify(workspaces)
    if (this.fingerprintByEnv.get(environmentId) === fingerprint) {
      return
    }
    this.fingerprintByEnv.set(environmentId, fingerprint)
    this.entries.set(environmentId, { savedAt: Date.now(), workspaces: { ...workspaces } })
    this.scheduleSave()
  }

  remove(environmentId: string): void {
    this.fingerprintByEnv.delete(environmentId)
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
