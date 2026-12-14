import type { AppState } from '@/store/types'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { parentDirForWatchPath } from '@/components/right-sidebar/file-explorer/watching/file-explorer-watch-path'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import {
  getEditorExternalWatchTargetKey,
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'

/** A local tab file that is a symlink, or is still being checked; keys are comparison paths, `targetKey` once resolved. */
type LinkEntry = {
  linkPath: string
  linkKey: string
  root: EditorExternalWatchTarget
  targetKey: string | undefined
  /** The target's folder when the target lies outside the root, which no root watch sees. */
  outsideFolder: string | undefined
  /** While re-resolving a link last seen outside: that target, kept if it is gone so its recreation still reaches the tab. */
  lastOutsideKey: string | undefined
}

/** Open tabs on symlinked files: reports each change to a target under its links too, and asks to watch outside targets' folders. */
export class SymlinkedTabFiles {
  /** Per tab id. A tab whose file turns out not to be a link leaves this map. */
  private readonly links = new Map<string, LinkEntry>()
  /** Tab ids already checked, so a store update that opens no tab costs one lookup per tab. */
  private readonly checkedTabIds = new Set<string>()
  /** Links queued for main this pass, per root, so a restore of many tabs authorizes each root once. */
  private readonly pendingByRoot = new Map<string, [tabId: string, entry: LinkEntry][]>()
  private rootsTargets: readonly EditorExternalWatchTarget[] | null = null
  private rootsByWorktreeId = new Map<string, EditorExternalWatchTarget[]>()
  private outsideFoldersKey = '[]'

  /** `onOutsideFoldersChanged` gets SymlinkedTabFolderWatches entries, each already linked at its own folder. */
  constructor(private readonly onOutsideFoldersChanged: (foldersKey: string) => void = () => {}) {}

  /** Checks each newly opened local tab once and forgets closed ones. */
  sync(openFiles: AppState['openFiles'], targets: readonly EditorExternalWatchTarget[]): void {
    if (targets !== this.rootsTargets) {
      this.rootsTargets = targets
      this.rootsByWorktreeId = localFileRootsByWorktreeId(targets)
      // Why: a workspace trimmed from the watched set must release its outside folders too, and get them back on return.
      this.publishOutsideFolders()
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
      const root =
        getOpenFileRuntimeOwner(file) === null && !isVirtualEditorFile(file)
          ? roots.find((r) => isPathInsideOrEqual(r.worktreePath, file.filePath))
          : undefined
      if (root !== undefined) {
        this.resolve(file.id, file.filePath, root)
      }
    }
    if (checked < this.checkedTabIds.size) {
      this.forgetClosedTabs(openFiles)
      this.publishOutsideFolders()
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
    // Why after copying: a same-batch recreate of the target still reaches the tab; a dangling link resolves to null and keeps only its own path's events.
    if (deletedTargetKeys.size > 0) {
      for (const [tabId, { linkPath, root, targetKey }] of this.links) {
        if (targetKey !== undefined && deletedTargetKeys.has(targetKey)) {
          this.resolve(tabId, linkPath, root)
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
    for (const [tabId, { linkPath, linkKey, root }] of this.links) {
      if (
        changedPaths.has(linkKey) ||
        overflowPaths.some((path) => isPathInsideOrEqual(path, linkPath))
      ) {
        this.resolve(tabId, linkPath, root)
      }
    }
  }

  private resolve(tabId: string, linkPath: string, root: EditorExternalWatchTarget): void {
    const rootPath = root.worktreePath
    const previous = this.links.get(tabId)
    const entry: LinkEntry = {
      linkPath,
      linkKey: normalizeRuntimePathForComparison(linkPath),
      root,
      targetKey: undefined,
      outsideFolder: previous?.outsideFolder,
      lastOutsideKey:
        previous?.outsideFolder === undefined
          ? undefined
          : (previous.targetKey ?? previous.lastOutsideKey)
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
          for (const [index, [tabId, entry]] of pending.entries()) {
            // Why: the tab may have closed or been resolved again while main answered.
            if (this.links.get(tabId) !== entry) {
              continue
            }
            const target = resolved[index]
            if (target) {
              entry.targetKey = normalizeRuntimePathForComparison(target)
              entry.outsideFolder = isPathInsideOrEqual(rootPath, target)
                ? undefined
                : parentDirForWatchPath(target)
            } else if (entry.lastOutsideKey !== undefined) {
              entry.targetKey = entry.lastOutsideKey
            } else {
              this.links.delete(tabId)
            }
          }
          this.publishOutsideFolders()
        })
    }
    this.pendingByRoot.clear()
  }

  private publishOutsideFolders(): void {
    const watchedKeys = new Set(this.rootsTargets?.map(getEditorExternalWatchTargetKey))
    const entries = new Set<string>()
    for (const { root, outsideFolder } of this.links.values()) {
      if (outsideFolder !== undefined && watchedKeys.has(getEditorExternalWatchTargetKey(root))) {
        // Why the folder as its own link: only a watch on that folder is known to see the target.
        entries.add(
          JSON.stringify([getEditorExternalWatchTargetKey(root), outsideFolder, outsideFolder])
        )
      }
    }
    const key = JSON.stringify([...entries].sort())
    if (key !== this.outsideFoldersKey) {
      this.outsideFoldersKey = key
      this.onOutsideFoldersChanged(key)
    }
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
): Map<string, EditorExternalWatchTarget[]> {
  const roots = new Map<string, EditorExternalWatchTarget[]>()
  for (const target of targets) {
    // Why not SSH, runtime or WSL: their watchers are separate and report no link targets.
    if (
      target.runtimeEnvironmentId === null &&
      target.connectionId === undefined &&
      !isWslUncPath(target.worktreePath)
    ) {
      roots.set(target.worktreeId, [...(roots.get(target.worktreeId) ?? []), target])
    }
  }
  return roots
}
