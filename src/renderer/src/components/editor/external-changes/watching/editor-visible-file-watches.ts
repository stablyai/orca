import type {
  FileChangedPayload,
  FileWatchSnapshot
} from '../../../../../../shared/file-watch/file-watch-types'
import type {
  FsChangedPayload,
  FsChangeEvent
} from '../../../../../../shared/file-watch/filesystem-change-event'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { AppState } from '@/store/types'
import {
  forgetLocalWatchRoot,
  noteLocalWatchRootHeld,
  setLocalWatchRequestFailed
} from '../reload-from-disk/editor-watch-pause-store'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'
import { readFileForEchoVerification } from './editor-external-watch-disk-verification'
import type { VisibleFileWatchTarget } from './editor-visible-file-watch-targets'

export const VISIBLE_FILE_WATCH_DELAY_MS = 250

type HeldFileWatch = {
  id: string
  target: VisibleFileWatchTarget
  unavailable: boolean
  awaitingBaseline?: FileWatchSnapshot
}

let nextWatchOwner = 0

function sameSnapshot(a: FileWatchSnapshot, b: FileWatchSnapshot): boolean {
  if (a.state === 'bound' && b.state === 'bound') {
    return a.identity === b.identity && a.stamp === b.stamp
  }
  return a.state === b.state
}

const documentKey = (worktreeId: string, filePath: string): string =>
  `${worktreeId}\0${normalizeRuntimePathForComparison(filePath)}`

const isTombstoned = (mutation?: string): boolean =>
  mutation === 'deleted' || mutation === 'renamed'

/**
 * Holds one main file watch per visible uncovered file. A file shown again reconciles once when its
 * snapshot differs from the last one seen, which catches up a tab that changed while hidden.
 */
export class VisibleFileWatches {
  private readonly held = new Map<string, HeldFileWatch>()
  /** Per document whose watch has answered: the last snapshot seen. */
  private readonly reconciled = new Map<string, { snapshot: FileWatchSnapshot; document: string }>()
  private desired: ReadonlyMap<string, VisibleFileWatchTarget> = new Map()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private prunedFor: AppState['openFiles'] | null = null
  private stopAwaitingBaselines: (() => void) | null = null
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
    targets: ReadonlyMap<string, VisibleFileWatchTarget>,
    openFiles: AppState['openFiles']
  ): void {
    this.desired = targets
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (targets.size > 0 || this.held.size > 0) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        this.flush()
      }, VISIBLE_FILE_WATCH_DELAY_MS)
    }
    // Why: a closed tab's next open reads fresh, so its last snapshot would only hide a change.
    // Why per open-files change: a tab switch must not walk every open file.
    if (this.prunedFor !== openFiles && this.reconciled.size > 0) {
      this.prunedFor = openFiles
      let hasUnwanted = false
      for (const key of this.reconciled.keys()) {
        if (!targets.has(key)) {
          hasUnwanted = true
          break
        }
      }
      if (hasUnwanted) {
        const open = new Set(openFiles.map((file) => documentKey(file.worktreeId, file.filePath)))
        for (const [key, { document }] of this.reconciled) {
          if (!targets.has(key) && !open.has(document)) {
            this.reconciled.delete(key)
          }
        }
      }
    }
  }

  dispose(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.stopAwaitingBaselines?.()
    this.stopAwaitingBaselines = null
    this.desired = new Map()
    this.unsubscribe()
    for (const [key, held] of this.held) {
      this.release(key, held)
    }
    this.reconciled.clear()
  }

  private flush(): void {
    const targets = this.desired
    // Why acquire first: a path moving between two targets keeps main's shared watch armed.
    for (const [key, target] of targets) {
      if (!this.held.has(key)) {
        this.acquire(key, target)
      }
    }
    for (const [key, held] of this.held) {
      if (!targets.has(key)) {
        this.release(key, held)
      }
    }
  }

  private acquire(key: string, target: VisibleFileWatchTarget): void {
    const held: HeldFileWatch = { id: `${this.owner}:${++this.nextId}`, target, unavailable: false }
    this.held.set(key, held)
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
            this.settle(key, held, result.snapshot, 'answer')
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
    this.clearAwait(held)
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

  private clearAwait(held: HeldFileWatch): void {
    if (held.awaitingBaseline !== undefined) {
      held.awaitingBaseline = undefined
      this.syncBaselineSubscription()
    }
  }

  private syncBaselineSubscription(): void {
    const awaiting = [...this.held.values()].some((held) => held.awaitingBaseline !== undefined)
    if (awaiting && !this.stopAwaitingBaselines) {
      this.stopAwaitingBaselines = subscribeAppStoreKeys(['openFiles'], () =>
        this.checkAwaitingBaselines()
      )
    } else if (!awaiting && this.stopAwaitingBaselines) {
      this.stopAwaitingBaselines()
      this.stopAwaitingBaselines = null
    }
  }

  private checkAwaitingBaselines(): void {
    const filesById = openFileIndex(useAppStore.getState().openFiles)
    let ready: [string, HeldFileWatch, FileWatchSnapshot][] | undefined
    for (const [key, held] of this.held) {
      const snapshot = held.awaitingBaseline
      const file = snapshot ? filesById.get(held.target.fileId) : undefined
      if (
        snapshot &&
        file &&
        (file.lastKnownDiskSignature !== undefined || isTombstoned(file.externalMutation))
      ) {
        ;(ready ??= []).push([key, held, snapshot])
        held.awaitingBaseline = undefined
      }
    }
    if (!ready) {
      return
    }
    this.syncBaselineSubscription()
    for (const [key, held, snapshot] of ready) {
      void this.catchUp(key, held, snapshot)
    }
  }

  private record(key: string, held: HeldFileWatch, snapshot: FileWatchSnapshot): void {
    this.reconciled.set(key, {
      snapshot,
      document: documentKey(held.target.worktreeId, held.target.documentPath)
    })
  }

  private isClosedPendingRelease(key: string, held: HeldFileWatch): boolean {
    return (
      !this.desired.has(key) &&
      !openFileIndex(useAppStore.getState().openFiles).has(held.target.fileId)
    )
  }

  private settle(
    key: string,
    held: HeldFileWatch,
    snapshot: FileWatchSnapshot,
    source: 'answer' | 'event'
  ): void {
    // Why: a closed tab's watch awaits flush release and has nothing to reload or remember.
    if (this.isClosedPendingRelease(key, held)) {
      return
    }
    const previous = this.reconciled.get(key)?.snapshot
    if (previous === undefined && snapshot.state === 'bound' && source === 'answer') {
      void this.catchUp(key, held, snapshot)
      return
    }
    this.clearAwait(held)
    this.record(key, held, snapshot)
    if (previous === undefined || !sameSnapshot(previous, snapshot)) {
      this.reconcileAs(held.target, snapshot.state === 'missing' ? 'delete' : 'update')
    }
  }

  /** No snapshot was seen before this answer, so compare this one tab's disk text with its baseline. */
  private async catchUp(
    key: string,
    held: HeldFileWatch,
    snapshot: FileWatchSnapshot
  ): Promise<void> {
    if (this.held.get(key) !== held || this.reconciled.has(key)) {
      return
    }
    const { target } = held
    const file = openFileIndex(useAppStore.getState().openFiles).get(target.fileId)
    if (!file) {
      return
    }
    // Why: a deleted or renamed mark is cleared only by the reconcile, even when the text is unchanged.
    if (isTombstoned(file.externalMutation)) {
      this.record(key, held, snapshot)
      this.reconcileAs(target, 'update')
      return
    }
    const baseline = file.lastKnownDiskSignature
    // Why: the panel's first read may still be in flight; verify once it stamps rather than trusting this snapshot.
    if (baseline === undefined) {
      held.awaitingBaseline = snapshot
      this.syncBaselineSubscription()
      return
    }
    const runtimeEnvironmentId = file.runtimeEnvironmentId?.trim() || target.runtimeEnvironmentId
    const disk = await readFileForEchoVerification(target, file, runtimeEnvironmentId).catch(
      () => null
    )
    // Why: a failed read proves no change; a released watch, closed tab, or newer live-event snapshot wins.
    if (
      !disk ||
      this.held.get(key) !== held ||
      this.reconciled.has(key) ||
      this.isClosedPendingRelease(key, held)
    ) {
      return
    }
    this.record(key, held, snapshot)
    if (disk.isBinary || getDiskBaselineSignature(disk.content) !== baseline) {
      this.reconcileAs(target, 'update')
    }
  }

  // Why one file event in its folder: the workspace pipeline then marks, reloads or tombstones only that tab.
  private reconcileAs(target: VisibleFileWatchTarget, kind: 'update' | 'delete'): void {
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
        this.clearAwait(held)
        this.reconciled.delete(key)
        this.reconcileAs(held.target, payload.kind)
      }
    }
  }
}
