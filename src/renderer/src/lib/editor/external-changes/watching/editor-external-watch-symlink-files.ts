import type { AppState } from '@/store/types'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import { isCoveredByRecursiveWatch } from './editor-external-watch-symlink-coverage'
import {
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'

/** A local tab file that is a symlink, or is still being checked; keys are comparison paths, `targetKey` once resolved. */
type LinkEntry = {
  linkPath: string
  linkKey: string
  rootPath: string
  targetKey: string | undefined
  wasWatched?: boolean
}

/** Open tabs on symlinked files whose target is inside the workspace: reports each change to a target under its links too. */
export class SymlinkedTabFiles {
  /** Per tab id. A tab whose file turns out not to be a link leaves this map. */
  private readonly links = new Map<string, LinkEntry>()
  /** Several tabs can share a path across workspaces, each with its own authorized root. */
  private readonly plainByPath = new Map<string, Map<string, LinkEntry>>()
  /** Tab ids already checked, so a store update that opens no tab costs one lookup per tab. */
  private readonly checkedTabIds = new Set<string>()
  /** Links queued for main this pass, per root, so a restore of many tabs authorizes each root once. */
  private readonly pendingByRoot = new Map<string, [tabId: string, entry: LinkEntry][]>()
  private rootsTargets: readonly EditorExternalWatchTarget[] | null = null
  private rootsByWorktreeId = new Map<string, string[]>()

  constructor(private readonly onResolved: () => void = () => {}) {}

  /** Whether this tab is a link whose target the workspace watch reports on, copied to the tab here. */
  watchesTab(tabId: string): boolean {
    const entry = this.links.get(tabId)
    return (
      entry?.targetKey !== undefined && isCoveredByRecursiveWatch(entry.targetKey, entry.rootPath)
    )
  }

  /** Checks each newly opened local tab once and forgets closed ones. */
  sync(openFiles: AppState['openFiles'], targets: readonly EditorExternalWatchTarget[]): void {
    if (targets !== this.rootsTargets) {
      this.rootsTargets = targets
      this.rootsByWorktreeId = localFileRootsByWorktreeId(targets)
    }
    let checked = 0
    for (const file of openFiles) {
      if (this.checkedTabIds.has(file.id)) {
        checked += 1
        continue
      }
      // Why skip without marking: a workspace whose local watch comes later checks its tabs then.
      const roots = this.rootsByWorktreeId.get(file.worktreeId)
      if (!roots) {
        continue
      }
      this.checkedTabIds.add(file.id)
      checked += 1
      const rootPath =
        getOpenFileRuntimeOwner(file) === null && !isVirtualEditorFile(file)
          ? roots.find((root) => isPathInsideOrEqual(root, file.filePath))
          : undefined
      if (rootPath !== undefined) {
        this.resolve(file.id, file.filePath, rootPath)
      }
    }
    if (checked < this.checkedTabIds.size) {
      this.forgetClosedTabs(openFiles)
    }
  }

  /** For a local watch: adds a copy of each create or update on a link's target under the link's path, so the link's tab reloads. */
  withLinkEvents(payload: FsChangedPayload, runtimeEnvironmentId: string | null): FsChangedPayload {
    if (
      (this.links.size === 0 &&
        (this.plainByPath.size === 0 ||
          payload.events.every((event) => event.kind === 'overflow'))) ||
      runtimeEnvironmentId !== null ||
      payload.connectionId !== undefined
    ) {
      return payload
    }
    const eventPaths = payload.events.map((event) =>
      normalizeRuntimePathForComparison(event.absolutePath)
    )
    this.resolveLinksTouchedBy(payload, eventPaths)
    const linksByTarget = new Map<string, Set<string>>()
    for (const { linkPath, targetKey } of this.links.values()) {
      if (targetKey !== undefined) {
        linksByTarget.set(targetKey, (linksByTarget.get(targetKey) ?? new Set()).add(linkPath))
      }
    }
    let events: FsChangedPayload['events'] | undefined
    const deletedTargetKeys = new Set<string>()
    for (const [index, event] of payload.events.entries()) {
      const links = linksByTarget.get(eventPaths[index])
      if (!links) {
        continue
      }
      // Why not copy a delete: a retargeted hop (a chained link or linked folder) leaves the target stale, and a copy would tombstone a tab whose file exists.
      if (event.kind === 'delete') {
        deletedTargetKeys.add(eventPaths[index])
        continue
      }
      if (event.kind !== 'create' && event.kind !== 'update') {
        continue
      }
      events ??= [...payload.events]
      for (const linkPath of links) {
        events.push({ ...event, absolutePath: linkPath })
      }
    }
    // Why after copying: a same-batch recreate of the target still reaches the tab; a dangling link resolves to null and keeps only its own path's events.
    if (deletedTargetKeys.size > 0) {
      for (const [tabId, { linkPath, rootPath, targetKey }] of this.links) {
        if (targetKey !== undefined && deletedTargetKeys.has(targetKey)) {
          this.resolve(tabId, linkPath, rootPath)
        }
      }
    }
    return events ? { ...payload, events } : payload
  }

  // Why before copying: an event on a link may retarget it, and an overflow or resync may hide one; a stale target would copy another file's changes into the tab.
  private resolveLinksTouchedBy(payload: FsChangedPayload, eventPaths: readonly string[]): void {
    const changedPaths = new Set<string>()
    const overflowPaths = payload.resync ? [payload.worktreePath] : []
    for (const [index, event] of payload.events.entries()) {
      if (event.kind === 'overflow') {
        overflowPaths.push(event.absolutePath)
        continue
      }
      changedPaths.add(eventPaths[index])
      if (event.oldAbsolutePath) {
        changedPaths.add(normalizeRuntimePathForComparison(event.oldAbsolutePath))
      }
    }
    for (const [tabId, { linkPath, linkKey, rootPath }] of this.links) {
      if (
        changedPaths.has(linkKey) ||
        overflowPaths.some((path) => isPathInsideOrEqual(path, linkPath))
      ) {
        this.resolve(tabId, linkPath, rootPath)
      }
    }
    for (const key of changedPaths) {
      const matches = this.plainByPath.get(key)
      if (!matches) {
        continue
      }
      this.plainByPath.delete(key)
      for (const [tabId, { linkPath, rootPath }] of matches) {
        this.resolve(tabId, linkPath, rootPath)
      }
    }
  }

  private resolve(tabId: string, linkPath: string, rootPath: string): void {
    const previous = this.links.get(tabId)
    const wasWatched =
      previous?.targetKey === undefined ? Boolean(previous?.wasWatched) : this.watchesTab(tabId)
    const entry: LinkEntry = {
      linkPath,
      linkKey: normalizeRuntimePathForComparison(linkPath),
      rootPath,
      targetKey: undefined,
      wasWatched
    }
    this.links.set(tabId, entry)
    if (this.pendingByRoot.size === 0) {
      queueMicrotask(() => this.sendPending())
    }
    const pending = this.pendingByRoot.get(rootPath)
    if (pending) {
      pending.push([tabId, entry])
    } else {
      this.pendingByRoot.set(rootPath, [[tabId, entry]])
    }
  }

  private sendPending(): void {
    for (const [rootPath, pending] of this.pendingByRoot) {
      void window.api.fs
        .resolveSymlinkedFiles({ rootPath, filePaths: pending.map(([, entry]) => entry.linkPath) })
        // Why swallow: a tab that can't be resolved keeps today's behavior, reloading only on its own path.
        .catch(() => [])
        .then((resolved) => {
          let changed = false
          for (const [index, [tabId, entry]] of pending.entries()) {
            // Why: the tab may have closed or been resolved again while main answered.
            if (this.links.get(tabId) !== entry) {
              continue
            }
            const target = resolved[index]
            if (target) {
              entry.targetKey = normalizeRuntimePathForComparison(target)
            } else {
              this.links.delete(tabId)
              const matches = this.plainByPath.get(entry.linkKey) ?? new Map<string, LinkEntry>()
              matches.set(tabId, entry)
              this.plainByPath.set(entry.linkKey, matches)
            }
            if (entry.wasWatched || this.watchesTab(tabId)) {
              changed = true
            }
          }
          if (changed) {
            this.onResolved()
          }
        })
    }
    this.pendingByRoot.clear()
  }

  private forgetClosedTabs(openFiles: AppState['openFiles']): void {
    const openIds = new Set(openFiles.map((file) => file.id))
    for (const tabId of this.checkedTabIds) {
      if (!openIds.has(tabId)) {
        this.checkedTabIds.delete(tabId)
        this.links.delete(tabId)
      }
    }
    for (const [key, matches] of this.plainByPath) {
      for (const tabId of matches.keys()) {
        if (!openIds.has(tabId)) {
          matches.delete(tabId)
        }
      }
      if (matches.size === 0) {
        this.plainByPath.delete(key)
      }
    }
  }
}

function localFileRootsByWorktreeId(
  targets: readonly EditorExternalWatchTarget[]
): Map<string, string[]> {
  const roots = new Map<string, string[]>()
  for (const target of targets) {
    // Why not SSH, runtime or WSL: their watchers are separate and report no link targets.
    if (
      target.runtimeEnvironmentId === null &&
      target.connectionId === undefined &&
      !isWslUncPath(target.worktreePath)
    ) {
      roots.set(target.worktreeId, [...(roots.get(target.worktreeId) ?? []), target.worktreePath])
    }
  }
  return roots
}
