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
    this.file.initialize(profileDirectory)
  }

  flushPending(): Promise<void> {
    return this.file.flushPending()
  }

  ready(): Promise<void> {
    return this.file.ready()
  }

  get(environmentId: string): Readonly<ServerTabSelection> | undefined {
    return this.file.entries.get(environmentId)
  }

  /** Merged by group, since two windows can each draw some groups of one workspace. */
  apply(
    environmentId: string,
    selections: NonNullable<PureClientDesktopOverlayPatch['tabSelectionSet']>
  ): boolean {
    const entry = this.file.entries.get(environmentId) ?? {}
    let changed = false
    for (const [worktreeId, selection] of Object.entries(selections)) {
      const previous = entry[worktreeId]
      const kept = Object.entries(previous?.groups ?? {}).filter(
        ([groupId]) => this.hasGroup?.(environmentId, worktreeId, groupId) ?? true
      )
      const next = { ...selection, groups: { ...Object.fromEntries(kept), ...selection.groups } }
      if (!structuralValuesEqual(previous, next)) {
        entry[worktreeId] = next
        changed = true
      }
    }
    if (changed) {
      this.save(environmentId, entry)
    }
    return changed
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
    return true
  }

  remove(environmentId: string): void {
    this.file.remove(environmentId)
  }

  flushPendingOrThrow(): void {
    if (this.file.hasPendingWrite()) {
      this.file.flushOrThrow()
    }
  }

  dispose(): void {
    this.file.dispose()
  }

  private save(environmentId: string, entry: ServerTabSelection): void {
    this.file.markMutated(environmentId)
    this.file.entries.set(environmentId, entry)
    this.file.scheduleSave()
  }
}
