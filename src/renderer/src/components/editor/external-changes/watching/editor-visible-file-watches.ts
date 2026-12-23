import type {
  FileChangedPayload,
  FileWatchSnapshot as Snapshot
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

type WatchTargets = ReadonlyMap<string, VisibleFileWatchTarget>
type WatchSource = 'answer' | 'event'
type ReconciledWatch = { snapshot: Snapshot; document: string; verified: boolean }

type HeldFileWatch = {
  id: string
  target: VisibleFileWatchTarget
  unavailable: boolean
  snapshotOnly?: boolean
  resyncOnShow?: boolean
  awaitingBaseline?: Snapshot
}

let nextWatchOwner = 0

const sameSnapshot = (a: Snapshot, b: Snapshot): boolean =>
  a.state === 'bound' && b.state === 'bound'
    ? a.identity === b.identity && a.stamp === b.stamp
    : a.state === b.state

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
  /** Per document whose watch has answered: the last snapshot seen and whether it was verified. */
  private readonly reconciled = new Map<string, ReconciledWatch>()
  private desired: WatchTargets = new Map()
  private latestOpenFiles: AppState['openFiles'] = []
  private flushTimer?: ReturnType<typeof setTimeout>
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

  sync(targets: WatchTargets, openFiles: AppState['openFiles']): void {
    this.desired = targets
    this.latestOpenFiles = openFiles
    for (const [key, held] of this.held) {
      if (held.snapshotOnly && !targets.has(key)) {
        held.resyncOnShow = true
      }
    }
    if (this.stopAwaitingBaselines) {
      this.checkAwaitingBaselines()
    }
    clearTimeout(this.flushTimer)
    if (targets.size > 0 || this.held.size > 0 || this.reconciled.size > 0) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined
        this.flush()
      }, VISIBLE_FILE_WATCH_DELAY_MS)
    }
  }

  reacquire(): void {
    const r = [...this.held].filter(([, h]) => !h.snapshotOnly)
    r.forEach(([k, h]) => this.release(k, h, false))
    r.map(([k]) => [k, this.desired.get(k)] as const).forEach(([k, t]) => t && this.acquire(k, t))
  }

  dispose(): void {
    clearTimeout(this.flushTimer)
    this.stopAwaitingBaselines?.()
    this.stopAwaitingBaselines = this.prunedFor = null
    this.desired = new Map()
    this.latestOpenFiles = []
    this.unsubscribe()
    this.held.forEach((held, key) => this.release(key, held))
    this.reconciled.clear()
  }

  private flush(): void {
    const targets = this.desired
    // Why acquire first: a path moving between two targets keeps main's shared watch armed.
    for (const [key, target] of targets) {
      const current = this.held.get(key)
      if (
        !current ||
        current.resyncOnShow ||
        current.target.documentPath !== target.documentPath ||
        current.target.externalLink !== target.externalLink
      ) {
        if (current) {
          this.release(key, current)
        }
        this.acquire(key, target)
      } else {
        current.target = target
      }
    }
    for (const [key, held] of this.held) {
      if (!targets.has(key)) {
        this.release(key, held)
      }
    }
    this.prune()
  }

  private prune(): void {
    // Why: a closed tab's next open reads fresh, so its last snapshot would only hide a change.
    // Why per open-files change: a tab switch must not walk every open file.
    if (this.prunedFor === this.latestOpenFiles || this.reconciled.size === 0) {
      return
    }
    this.prunedFor = this.latestOpenFiles
    if ([...this.reconciled.keys()].every((key) => this.desired.has(key))) {
      return
    }
    const open = new Set(this.latestOpenFiles.map((f) => documentKey(f.worktreeId, f.filePath)))
    for (const [key, { document }] of this.reconciled) {
      if (!this.desired.has(key) && !open.has(document)) {
        this.reconciled.delete(key)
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
          } else if (result.status === 'unsupported') {
            held.snapshotOnly = true
            held.resyncOnShow = !this.desired.has(key)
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

  private release(key: string, held: HeldFileWatch, notifyUnwatch = true): void {
    this.held.delete(key)
    this.clearAwait(held)
    if (notifyUnwatch && !held.snapshotOnly) {
      void window.api.fs.unwatchFile(held.id).catch(() => undefined)
    }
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

  private tabFor(key: string, held: HeldFileWatch) {
    return openFileIndex(useAppStore.getState().openFiles).get(
      (this.desired.get(key) ?? held.target).fileId
    )
  }

  private checkAwaitingBaselines(): void {
    const ready: [string, HeldFileWatch, Snapshot][] = []
    for (const [key, held] of this.held) {
      const snapshot = held.awaitingBaseline
      const file = snapshot ? this.tabFor(key, held) : undefined
      if (
        snapshot &&
        file &&
        (file.lastKnownDiskSignature !== undefined || isTombstoned(file.externalMutation))
      ) {
        ready.push([key, held, snapshot])
        held.awaitingBaseline = undefined
      }
    }
    if (ready.length === 0) {
      return
    }
    this.syncBaselineSubscription()
    ready.forEach(([key, held, snapshot]) => void this.catchUp(key, held, snapshot))
  }

  private record(key: string, held: HeldFileWatch, snapshot: Snapshot, verified: boolean): void {
    const document = documentKey(held.target.worktreeId, held.target.documentPath)
    this.reconciled.set(key, { snapshot, document, verified })
  }

  private settle(key: string, held: HeldFileWatch, snapshot: Snapshot, source: WatchSource): void {
    const previous = this.reconciled.get(key)
    if (!previous?.verified && snapshot.state === 'bound' && source === 'answer') {
      void this.catchUp(key, held, snapshot)
      return
    }
    this.clearAwait(held)
    this.record(key, held, snapshot, true)
    if (!previous || !sameSnapshot(previous.snapshot, snapshot)) {
      this.reconcileAs(held.target, snapshot.state === 'missing' ? 'delete' : 'update')
    }
  }

  /** No verified snapshot yet, so compare this tab's disk text with its baseline, or its last stat snapshot. */
  private async catchUp(key: string, held: HeldFileWatch, snapshot: Snapshot): Promise<void> {
    if (this.held.get(key) !== held || this.reconciled.get(key)?.verified) {
      return
    }
    const file = this.tabFor(key, held)
    if (!file) {
      return
    }
    const { target } = held
    // Why: a deleted or renamed mark is cleared only by the reconcile, even when the text is unchanged.
    if (isTombstoned(file.externalMutation)) {
      this.record(key, held, snapshot, true)
      this.reconcileAs(target, 'update')
      return
    }
    const baseline = file.lastKnownDiskSignature
    // Why: the panel's first read may still be in flight; keep waiting for a stamp, and use the stat snapshot until one arrives.
    if (baseline === undefined) {
      const previous = this.reconciled.get(key)
      this.record(key, held, snapshot, false)
      held.awaitingBaseline = snapshot
      this.syncBaselineSubscription()
      if (previous && !sameSnapshot(previous.snapshot, snapshot)) {
        this.reconcileAs(target, 'update')
      }
      return
    }
    const runtimeId = file.runtimeEnvironmentId?.trim() || target.runtimeEnvironmentId
    const disk = await readFileForEchoVerification(target, file, runtimeId).catch(() => null)
    // Why: a failed read proves no change; a released watch or newer verified snapshot wins.
    if (!disk || this.held.get(key) !== held || this.reconciled.get(key)?.verified) {
      return
    }
    this.record(key, held, snapshot, true)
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
      if (payload.kind === 'delete' && held.target.externalLink) {
        // An intermediate link may now point elsewhere. Reopen by the tab path before marking it deleted.
        held.resyncOnShow = true
        this.sync(this.desired, this.latestOpenFiles)
      } else if (payload.kind === 'unavailable') {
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
