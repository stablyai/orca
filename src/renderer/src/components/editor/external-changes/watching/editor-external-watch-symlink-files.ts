import type { AppState } from '@/store/types'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { ExternalFileLink } from '../../../../../../shared/file-watch/file-watch-types'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import { isCoveredByRecursiveWatch } from './editor-external-watch-symlink-coverage'
import {
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'

export type LinkCoverage = 'covered' | ExternalFileLink | null

/** A local tab file that is a symlink, or is still being checked; keys are comparison paths, `targetKey` once resolved. */
type LinkEntry = {
  linkPath: string
  linkKey: string
  rootPath: string
  targetKey: string | undefined
  coverage: LinkCoverage
}

/** Mirrors in-workspace changes onto links and identifies links needing a visible file watch. */
export class SymlinkedTabFiles {
  /** Per tab id. A tab whose file turns out not to be a link leaves this map. */
  private readonly links = new Map<string, LinkEntry>()
  /** Tab ids already checked, so a store update that opens no tab costs one lookup per tab. */
  private readonly checkedTabIds = new Set<string>()
  /** Links queued for main this pass, per root, so a restore of many tabs authorizes each root once. */
  private readonly pendingByRoot = new Map<string, [tabId: string, entry: LinkEntry][]>()
  private rootsTargets: readonly EditorExternalWatchTarget[] | null = null
  private rootsByWorktreeId = new Map<string, string[]>()

  constructor(private readonly onResolved: () => void = () => {}) {}

  coverageForTab(tabId: string): LinkCoverage {
    return this.links.get(tabId)?.coverage ?? null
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
      this.links.size === 0 ||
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
    // Copy a same-batch recreation before checking the link again.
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
  }

  private resolve(tabId: string, linkPath: string, rootPath: string): void {
    const entry: LinkEntry = {
      linkPath,
      linkKey: normalizeRuntimePathForComparison(linkPath),
      rootPath,
      targetKey: undefined,
      coverage: this.coverageForTab(tabId)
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
        // A failed batch says nothing about the destination. Keep any active outside watch.
        .catch(() => [])
        .then((resolved) => {
          let changed = false
          for (const [index, [tabId, entry]] of pending.entries()) {
            // Why: the tab may have closed or been resolved again while main answered.
            if (this.links.get(tabId) !== entry) {
              continue
            }
            const previous = entry.coverage
            const target = resolved[index]
            if (typeof target === 'string') {
              entry.targetKey = normalizeRuntimePathForComparison(target)
              entry.coverage = isCoveredByRecursiveWatch(entry.targetKey, rootPath)
                ? 'covered'
                : null
            } else if (target && 'outsideRoot' in target) {
              // A fresh marker rebinds the watch even if a new destination is also outside.
              entry.coverage = target
            } else if (target === null || previous === null) {
              this.links.delete(tabId)
            } else if (previous === 'covered') {
              entry.coverage = null
            } else if (target?.unresolved) {
              // A replacement can point to a missing file. Rebind through the link to see its creation.
              entry.coverage = { outsideRoot: true }
            }
            if (previous !== this.coverageForTab(tabId)) {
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
