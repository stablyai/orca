// Which tab each group shows on paired servers. Its own file, so a tab switch never re-serializes
// the unsaved drafts and browser pages in the desktop overlay.

import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import { isPlainRecord } from '#shared/validation/plain-record'
import type {
  PureClientDesktopOverlayPatch,
  PureClientTabSelection
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { PerServerJsonFile } from './per-server-json-file'

export const REMOTE_SERVER_TAB_SELECTION_FILE_NAME = 'remote-server-tab-selection.json'
const TAB_SELECTION_VERSION = 1

/** Shared by windows: only the one drawing a workspace reports it, so the latest report wins. */
type ServerTabSelection = Record<string, PureClientTabSelection>

function parseTabSelection(raw: unknown): PureClientTabSelection | null {
  if (!isPlainRecord(raw) || !isPlainRecord(raw.groups)) {
    return null
  }
  const groups: Record<string, { activeTabId: string; recentTabIds: string[] }> = {}
  for (const [groupId, group] of Object.entries(raw.groups)) {
    if (isPlainRecord(group) && typeof group.activeTabId === 'string') {
      const recent = Array.isArray(group.recentTabIds) ? group.recentTabIds : []
      groups[groupId] = {
        activeTabId: group.activeTabId,
        recentTabIds: recent.filter((id): id is string => typeof id === 'string')
      }
    }
  }
  return {
    ...(typeof raw.activeGroupId === 'string' ? { activeGroupId: raw.activeGroupId } : {}),
    groups
  }
}

function parsePersistedFile(raw: unknown): Map<string, ServerTabSelection> {
  const out = new Map<string, ServerTabSelection>()
  if (!isPlainRecord(raw) || raw.version !== TAB_SELECTION_VERSION || !isPlainRecord(raw.servers)) {
    return out
  }
  for (const [envId, workspaces] of Object.entries(raw.servers)) {
    if (!envId || !isPlainRecord(workspaces)) {
      continue
    }
    const entry: ServerTabSelection = {}
    for (const [worktreeId, selectionRaw] of Object.entries(workspaces)) {
      const parsed = parseTabSelection(selectionRaw)
      if (parsed) {
        entry[worktreeId] = parsed
      }
    }
    if (Object.keys(entry).length > 0) {
      out.set(envId, entry)
    }
  }
  return out
}

export class RemoteServerTabSelectionStore {
  private readonly file: PerServerJsonFile<ServerTabSelection>
  private readonly listeners = new Set<
    (environmentId: string, worktreeIds: readonly string[]) => void
  >()

  constructor(
    debounceMs?: number,
    private readonly hasGroup?: (
      environmentId: string,
      worktreeId: string,
      groupId: string
    ) => boolean
  ) {
    this.file = new PerServerJsonFile(
      REMOTE_SERVER_TAB_SELECTION_FILE_NAME,
      TAB_SELECTION_VERSION,
      parsePersistedFile,
      debounceMs
    )
  }

  initialize(profileDirectory: string): void {
    this.file.initialize(profileDirectory, (environmentIds) => {
      for (const environmentId of environmentIds) {
        this.notify(environmentId, [])
      }
    })
  }

  ready(): Promise<void> {
    return this.file.ready()
  }

  get(environmentId: string): Readonly<ServerTabSelection> | undefined {
    return this.file.entries.get(environmentId)
  }

  /** Observe tab-selection changes in memory; empty `worktreeIds` means the whole server cleared. */
  onTabSelectionChanged(
    listener: (environmentId: string, worktreeIds: readonly string[]) => void
  ): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Merged by group, since two windows can each draw some groups of one workspace. */
  apply(
    environmentId: string,
    selections: NonNullable<PureClientDesktopOverlayPatch['tabSelectionSet']>
  ): boolean {
    const entry = this.file.entries.get(environmentId) ?? {}
    const changedWorktrees: string[] = []
    for (const [worktreeId, selection] of Object.entries(selections)) {
      const previous = entry[worktreeId]
      const kept = Object.entries(previous?.groups ?? {}).filter(
        ([groupId]) => this.hasGroup?.(environmentId, worktreeId, groupId) ?? true
      )
      const next = { ...selection, groups: { ...Object.fromEntries(kept), ...selection.groups } }
      if (!structuralValuesEqual(previous, next)) {
        entry[worktreeId] = next
        changedWorktrees.push(worktreeId)
      }
    }
    if (changedWorktrees.length > 0) {
      this.save(environmentId, entry)
      this.notify(environmentId, changedWorktrees)
    }
    return changedWorktrees.length > 0
  }

  removeWorkspaces(environmentId: string, removedWorktreeIds: readonly string[]): boolean {
    const entry = this.file.entries.get(environmentId)
    const removed = removedWorktreeIds.filter((worktreeId) => entry && worktreeId in entry)
    if (!entry || removed.length === 0) {
      return false
    }
    for (const worktreeId of removed) {
      delete entry[worktreeId]
    }
    this.save(environmentId, entry)
    this.notify(environmentId, removed)
    return true
  }

  remove(environmentId: string): void {
    const hadEntry = this.file.entries.has(environmentId)
    this.file.remove(environmentId)
    if (hadEntry) {
      this.notify(environmentId, [])
    }
  }

  dispose(): void {
    this.listeners.clear()
    this.file.dispose()
  }

  private notify(environmentId: string, worktreeIds: readonly string[]): void {
    for (const listener of this.listeners) {
      try {
        listener(environmentId, worktreeIds)
      } catch {
        // A failing observer must not disrupt tab-selection persistence.
      }
    }
  }

  private save(environmentId: string, entry: ServerTabSelection): void {
    this.file.markMutated(environmentId)
    this.file.entries.set(environmentId, entry)
    this.file.scheduleSave()
  }
}
