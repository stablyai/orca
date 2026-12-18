import type {
  FileChangedPayload,
  FileWatchSnapshot
} from '../../../../../../shared/file-watch/file-watch-types'
import type {
  FsChangedPayload,
  FsChangeEvent
} from '../../../../../../shared/file-watch/filesystem-change-event'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { useAppStore } from '@/store'
import { externalChangePathKeyFor } from '@/store/slices/editor/buffers/editor-buffer-identity'
import type { AppState } from '@/store/types'
import {
  forgetLocalWatchRoot,
  noteLocalWatchRootHeld,
  setLocalWatchRequestFailed
} from '../reload-from-disk/editor-watch-pause-store'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'

type HeldFileWatch = {
  id: string
  target: EditorExternalWatchTarget & { documentPath: string }
  unavailable: boolean
}

let nextWatchOwner = 0

function sameSnapshot(a: FileWatchSnapshot | undefined, b: FileWatchSnapshot): boolean {
  if (a?.state === 'bound' && b.state === 'bound') {
    return a.identity === b.identity && a.stamp === b.stamp
  }
  return a?.state === b.state
}

const documentKey = (worktreeId: string, filePath: string): string =>
  `${worktreeId}\0${normalizeRuntimePathForComparison(filePath)}`

/** Whether a tab this watch reconciles (same path key and runtime owner) has unsaved edits with no disk baseline. */
function hasUnbaselinedEdits(target: HeldFileWatch['target']): boolean {
  const pathKey = externalChangePathKeyFor(target.worktreePath)
  const documentPath = pathKey(target.documentPath)
  return useAppStore
    .getState()
    .openFiles.some(
      (file) =>
        file.isDirty &&
        file.lastKnownDiskSignature === undefined &&
        file.mode !== 'diff' &&
        file.worktreeId === target.worktreeId &&
        (file.runtimeEnvironmentId?.trim() || null) === target.runtimeEnvironmentId &&
        pathKey(file.filePath) === documentPath
    )
}

/**
 * Holds one main file watch per visible uncovered file. A file shown again reconciles once when its
 * snapshot differs from the last one seen, which catches up a tab that changed while hidden.
 */
export class VisibleFileWatches {
  private readonly held = new Map<string, HeldFileWatch>()
  /** Per document shown so far: the last snapshot seen, or none while its first watch has not answered. */
  private readonly reconciled = new Map<
    string,
    { snapshot: FileWatchSnapshot | undefined; document: string }
  >()
  private prunedFor: AppState['openFiles'] | null = null
  private readonly owner = `visible-file-${++nextWatchOwner}`
  private nextId = 0
  private readonly unsubscribe: () => void

  constructor(
    private readonly reconcile: (
      payload: FsChangedPayload,
      target: EditorExternalWatchTarget
    ) => void
  ) {
    this.unsubscribe = window.api.fs.onFileChanged((payload) => this.onFileChanged(payload))
  }

  sync(
    targets: ReadonlyMap<string, EditorExternalWatchTarget>,
    openFiles: AppState['openFiles']
  ): void {
    // Why acquire first: a path moving between two targets keeps main's shared watch armed.
    for (const [key, target] of targets) {
      if (!this.held.has(key) && target.documentPath) {
        this.acquire(key, { ...target, documentPath: target.documentPath })
      }
    }
    for (const [key, held] of this.held) {
      if (!targets.has(key)) {
        this.release(key, held)
      }
    }
    // Why: a closed tab's next open reads fresh, so its last snapshot would only hide a change.
    // Why per open-files change: a tab switch must not walk every open file.
    if (this.prunedFor !== openFiles && this.reconciled.size > this.held.size) {
      this.prunedFor = openFiles
      const open = new Set(openFiles.map((file) => documentKey(file.worktreeId, file.filePath)))
      for (const [key, { document }] of this.reconciled) {
        if (!this.held.has(key) && !open.has(document)) {
          this.reconciled.delete(key)
        }
      }
    }
  }

  dispose(): void {
    this.unsubscribe()
    for (const [key, held] of this.held) {
      this.release(key, held)
    }
    this.reconciled.clear()
  }

  private acquire(key: string, target: HeldFileWatch['target']): void {
    const held: HeldFileWatch = { id: `${this.owner}:${++this.nextId}`, target, unavailable: false }
    this.held.set(key, held)
    // Why only then: the tab has just read the file. A later show with no snapshot yet may have missed a change.
    const firstShow = !this.reconciled.has(key)
    if (firstShow) {
      const document = documentKey(target.worktreeId, target.documentPath)
      this.reconciled.set(key, { snapshot: undefined, document })
    }
    void window.api.fs
      .watchFile({ id: held.id, filePath: target.documentPath, access: target.access })
      .then(
        (result) => {
          if (this.held.get(key) !== held) {
            return
          }
          if (result.status === 'unavailable') {
            this.markUnavailable(held)
          }
          if (result.snapshot) {
            this.settle(key, held, result.snapshot, firstShow ? 'first-show' : 'shown-again')
          }
        },
        () => {
          if (this.held.get(key) === held) {
            this.markUnavailable(held)
          }
        }
      )
  }

  private release(key: string, held: HeldFileWatch): void {
    this.held.delete(key)
    void window.api.fs.unwatchFile(held.id).catch(() => undefined)
    if (held.unavailable) {
      const path = held.target.documentPath
      const pathKey = normalizeRuntimePathForComparison(path)
      const stillFailed = [...this.held.values()].some(
        (h) => h.unavailable && normalizeRuntimePathForComparison(h.target.documentPath) === pathKey
      )
      if (!stillFailed) {
        forgetLocalWatchRoot(path)
      }
    }
  }

  private markUnavailable(held: HeldFileWatch): void {
    held.unavailable = true
    // Why a held root: the deepest held root decides the file's paused state, so the header's reload control shows.
    noteLocalWatchRootHeld(held.target.documentPath)
    setLocalWatchRequestFailed(held.target.documentPath, true)
  }

  private settle(
    key: string,
    held: HeldFileWatch,
    snapshot: FileWatchSnapshot,
    source: 'first-show' | 'shown-again' | 'event'
  ): void {
    const previous = this.reconciled.get(key)?.snapshot
    const { worktreeId, documentPath } = held.target
    this.reconciled.set(key, { snapshot, document: documentKey(worktreeId, documentPath) })
    // Why not a first look: the tab just read the file, and a change nobody saw would flag unsaved edits as a conflict.
    const firstLook =
      source === 'first-show' && previous === undefined && snapshot.state === 'bound'
    if (firstLook || sameSnapshot(previous, snapshot)) {
      return
    }
    // Why: with no snapshot before, a clean tab re-reads, but unsaved edits with no disk baseline have nothing to verify against.
    // A live event is a real change, so only the watch's own answer may skip.
    const unproven =
      source === 'shown-again' && previous === undefined && snapshot.state === 'bound'
    if (!unproven || !hasUnbaselinedEdits(held.target)) {
      this.reconcileAs(held.target, snapshot.state === 'missing' ? 'delete' : 'update')
    }
  }

  // Why one file event in its folder: the workspace pipeline then marks, reloads or tombstones only that tab.
  private reconcileAs(target: HeldFileWatch['target'], kind: 'update' | 'delete'): void {
    const absolutePath = target.documentPath
    const event: FsChangeEvent =
      kind === 'update' ? { kind, absolutePath, isDirectory: false } : { kind, absolutePath }
    this.reconcile({ worktreePath: target.worktreePath, events: [event] }, target)
  }

  private onFileChanged(payload: FileChangedPayload): void {
    for (const [key, held] of this.held) {
      if (held.target.documentPath !== payload.filePath) {
        continue
      }
      if (payload.kind === 'unavailable') {
        this.markUnavailable(held)
      } else if (payload.snapshot) {
        this.settle(key, held, payload.snapshot, 'event')
      } else {
        this.reconciled.delete(key)
        this.reconcileAs(held.target, payload.kind)
      }
    }
  }
}
