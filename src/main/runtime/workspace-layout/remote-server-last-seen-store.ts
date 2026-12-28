// Offline "last seen" tab list for layout.remoteClient.v1 paired servers.
// Persisted debounced and at quit outside profile-state.db; never indexed by TerminalSurfaceIndex or
// WorkspaceLayoutProjection, strips server-local/transient pane state while retaining live terminalHandle
// for offline reattach, never written back to the server, and updates incrementally per workspace.

import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { PerServerJsonFile } from './per-server-json-file'
import {
  mergeDesktopOverlayIntoSession,
  projectLastSeenWorkspaceSession,
  projectLastSeenWorkspaceSessionResult,
  stripLivePaneBindings,
  type LastSeenProjectionResult
} from './remote-server-last-seen-projection'
import { isPlainRecord } from '#shared/validation/plain-record'

export {
  mergeDesktopOverlayIntoSession,
  projectLastSeenWorkspaceSession,
  projectLastSeenWorkspaceSessionResult,
  stripLivePaneBindings,
  type LastSeenProjectionResult
}

export const REMOTE_SERVER_LAST_SEEN_FILE_NAME = 'remote-server-last-seen.json'
const LAST_SEEN_VERSION = 1

type PersistedLastSeenEntry = {
  savedAt: number
  workspaces: Record<string, PublishedWorkspaceLayout>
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
      if (wsKey && wsKey !== FLOATING_TERMINAL_WORKTREE_ID && isPublishedLayoutLike(layout)) {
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
  private readonly file: PerServerJsonFile<PersistedLastSeenEntry>
  private readonly entries: Map<string, PersistedLastSeenEntry>
  private readonly workspaceFingerprints = new Map<string, Map<string, string>>()

  constructor(debounceMs?: number) {
    this.file = new PerServerJsonFile(
      REMOTE_SERVER_LAST_SEEN_FILE_NAME,
      LAST_SEEN_VERSION,
      parsePersistedFile,
      debounceMs
    )
    this.entries = this.file.entries
  }

  initialize(
    profileDirectory: string,
    onLoaded?: (environmentIds: readonly string[]) => void
  ): void {
    this.workspaceFingerprints.clear()
    this.file.initialize(profileDirectory, (environmentIds) => {
      for (const envId of environmentIds) {
        const fingerprints = new Map<string, string>()
        for (const [wsKey, layout] of Object.entries(this.entries.get(envId)!.workspaces)) {
          fingerprints.set(wsKey, JSON.stringify(layout))
        }
        this.workspaceFingerprints.set(envId, fingerprints)
      }
      onLoaded?.(environmentIds)
    })
  }

  ready(): Promise<void> {
    return this.file.ready()
  }

  has(environmentId: string): boolean {
    return this.entries.has(environmentId)
  }

  /** True too for a workspace not recorded yet, which says nothing about its groups. */
  readonly hasGroup = (environmentId: string, worktreeId: string, groupId: string): boolean =>
    this.entries
      .get(environmentId)
      ?.workspaces[worktreeId]?.groups.some((group) => group.id === groupId) ?? true

  listEnvironmentIds(): string[] {
    return [...this.entries.keys()]
  }

  get(environmentId: string): Readonly<Record<string, PublishedWorkspaceLayout>> | null {
    return this.entries.get(environmentId)?.workspaces ?? null
  }

  /** Replace the full workspace set for a server; returns the stored copy. */
  update(
    environmentId: string,
    workspaces: Readonly<Record<string, PublishedWorkspaceLayout>>
  ): Readonly<Record<string, PublishedWorkspaceLayout>> {
    this.file.markMutated(environmentId)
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
    for (const existingKey of fingerprints.keys()) {
      if (!(existingKey in workspaces)) {
        fingerprints.delete(existingKey)
        delete entry.workspaces[existingKey]
        changed = true
      }
    }
    for (const [wsKey, rawLayout] of Object.entries(workspaces)) {
      if (wsKey === FLOATING_TERMINAL_WORKTREE_ID) {
        continue
      }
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
      this.file.scheduleSave()
    }
    return entry.workspaces
  }

  /** Incrementally update only the changed/removed workspaces without touching the rest of the server. */
  updateWorkspacesDelta(
    environmentId: string,
    updated: readonly { readonly key: string; readonly layout: PublishedWorkspaceLayout }[],
    removedKeys: readonly string[]
  ): boolean {
    const filteredUpdated = updated.filter(({ key }) => key !== FLOATING_TERMINAL_WORKTREE_ID)
    const filteredRemoved = removedKeys.filter((key) => key !== FLOATING_TERMINAL_WORKTREE_ID)
    if (filteredUpdated.length === 0 && filteredRemoved.length === 0) {
      return false
    }
    this.file.markMutated(environmentId)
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
    for (const wsKey of filteredRemoved) {
      if (fingerprints.delete(wsKey) || wsKey in entry.workspaces) {
        delete entry.workspaces[wsKey]
        changed = true
      }
    }
    for (const { key, layout } of filteredUpdated) {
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
      this.file.scheduleSave()
    }
    return changed
  }

  remove(environmentId: string): void {
    this.workspaceFingerprints.delete(environmentId)
    this.file.remove(environmentId)
  }

  dispose(): void {
    this.file.dispose()
  }
}
