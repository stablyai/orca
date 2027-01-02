import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { joinPath } from '@/lib/path'
import {
  getOpenFilesForExternalFileChange,
  notifyEditorExternalFileChange
} from '@/lib/editor/autosave/editor-autosave'
import { markFileChangedOnDisk } from '@/components/editor/external-changes/editor-changed-on-disk-mark'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import {
  clearSelfWrite,
  getRecentSelfWrite,
  hasRecentSelfWrite,
  type RecentSelfWrite
} from '@/lib/editor/external-changes/editor-self-write-registry'
import { readEditorRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import type { EditorExternalWatchTarget } from '@/lib/editor/external-changes/watching/editor-external-watch-targets'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'

export type EditorExternalWatchNotification = {
  worktreeId: string
  worktreePath: string
  relativePath: string
  connectionId: string | undefined
  runtimeEnvironmentId: string | null
  access?: EditorExternalWatchTarget['access']
  allowLocalWindowsWslAliases?: true
  /** Set when a single-file watch reported this change; `worktreePath` is then the file's folder. */
  documentPath?: string
  /** Set when the change matched tabs under several spellings; only those on this one reload. */
  tabSpelling?: string
  indexedOpenFiles?: {
    matches: (openFiles: OpenFile[]) => OpenFile[]
  }
}

// Coalesce atomic-write reload bursts per owner/path to prevent EditorPanel fan-out (#826); never postpone an armed dispatch under sustained writes.
const EXTERNAL_RELOAD_DEBOUNCE_MS = 75
const pendingExternalReloads = new Map<string, EditorExternalWatchNotification>()

/**
 * The watch compares an unsaved tab with the disk itself. A reload for the other views of the file
 * must not mark that tab as changed, because the file may only have been moved or touched.
 */
function withoutUnsavedTabs(
  notification: EditorExternalWatchNotification
): EditorExternalWatchNotification {
  const matching = (openFiles: OpenFile[]): OpenFile[] =>
    getOpenFilesForExternalFileChange(openFiles, notification)
  const unsavedTabs = matching(useAppStore.getState().openFiles).filter((file) => file.isDirty)
  if (unsavedTabs.length === 0) {
    return notification
  }
  const unsavedIds = new Set(unsavedTabs.map((file) => file.id))
  // One that is saved or undone before the reload runs takes the new text like any clean tab.
  const matches = (openFiles: OpenFile[]): OpenFile[] =>
    matching(openFiles).filter((file) => !file.isDirty || !unsavedIds.has(file.id))
  return { ...notification, indexedOpenFiles: { matches } }
}

export function scheduleDebouncedEditorExternalReload(
  notification: EditorExternalWatchNotification
): void {
  armExternalReload(withoutUnsavedTabs(notification))
}

function armExternalReload(notification: EditorExternalWatchNotification): void {
  // Why the whole path for a file watch: its relative path is a bare name that same-named files share.
  const key = `${notification.worktreeId}::${notification.runtimeEnvironmentId ?? 'client'}::${notification.documentPath ?? notification.relativePath}::${notification.tabSpelling ?? ''}`
  const armed = pendingExternalReloads.has(key)
  pendingExternalReloads.set(key, notification)
  if (armed) {
    return
  }
  globalThis.setTimeout(() => {
    const latest = pendingExternalReloads.get(key)
    pendingExternalReloads.delete(key)
    if (latest) {
      compareNewlyUnsavedTabs(latest)
      notifyEditorExternalFileChange(withoutUnsavedTabs(latest))
    }
  }, EXTERNAL_RELOAD_DEBOUNCE_MS)
}

/** A tab first edited after the event was clean when the watch compared the unsaved ones. */
function compareNewlyUnsavedTabs(notification: EditorExternalWatchNotification): void {
  const newlyUnsaved = getOpenFilesForExternalFileChange(
    useAppStore.getState().openFiles,
    notification
  ).filter((file) => file.isDirty && !hasRecentSelfWrite(file.filePath, file.runtimeEnvironmentId))
  scheduleEditorChangedOnDiskMark(
    notification,
    notification,
    newlyUnsaved.map((file) => file.id)
  )
}

type EchoVerificationRead = ReturnType<typeof readEditorRuntimeFileContent>
type EchoVerificationSlot = {
  current: EchoVerificationRead
  /** Payloads in the task that issued `current` were emitted before the read reached disk. */
  joinable: boolean
  next: EchoVerificationRead | null
}
const echoVerificationReads = new Map<string, EchoVerificationSlot>()

function beginEchoVerificationRead(
  key: string,
  read: () => EchoVerificationRead
): EchoVerificationRead {
  const current = read()
  const slot: EchoVerificationSlot = { current, joinable: true, next: null }
  echoVerificationReads.set(key, slot)
  queueMicrotask(() => {
    slot.joinable = false
  })
  const release = (): void => {
    if (echoVerificationReads.get(key) === slot && !slot.next) {
      echoVerificationReads.delete(key)
    }
  }
  current.then(release, release)
  return current
}

// Share burst echo reads, but queue one fresh read for later-task events that the in-flight disk snapshot may have missed.
// Cross-worktree tabs read their own absolute paths; a file outside every workspace keeps its tab's access.
export function readFileForEchoVerification(
  target: EditorExternalWatchTarget,
  file: OpenFile,
  runtimeEnvironmentId: string | null
): EchoVerificationRead {
  const args = {
    runtimeEnvironmentId,
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId: file.worktreeId,
    connectionId: target.connectionId,
    expectedExternalSshTargetId: file.externalSshTargetId,
    access: target.access
  }
  const key = [
    args.runtimeEnvironmentId ?? '',
    args.connectionId ?? '',
    args.expectedExternalSshTargetId ?? '',
    args.access?.kind ?? '',
    args.filePath
  ].join('::')
  const read = (): EchoVerificationRead =>
    readEditorRuntimeFileContent({
      ...args,
      target: runtimeTargetForOwnerEnvironment(args.runtimeEnvironmentId ?? null),
      // Why: echo checks compare an open notebook tab's disk text; they never show it raw.
      notebookLimit: true
    })
  const slot = echoVerificationReads.get(key)
  if (!slot) {
    return beginEchoVerificationRead(key, read)
  }
  if (slot.joinable) {
    return slot.current
  }
  slot.next ??= slot.current.then(
    () => beginEchoVerificationRead(key, read),
    () => beginEchoVerificationRead(key, read)
  )
  return slot.next
}

// Per-file generation so a newer disk-verification read supersedes an older one across live updates and self-move checks.
const liveDiskVerifyGeneration = new Map<string, number>()
let liveDiskVerifyCounter = 0

type LiveDiskVerifyCandidate = {
  paired?: (files: OpenFile[]) => OpenFile | undefined
  fileId: string
  baseline: string | undefined
  generation: number
  /** Present for self-move verification; a newer move re-homing the tab supersedes this verification, even across a rekey. */
  operationId?: string
}

// Fails closed: `false` (anything but a proven match) surfaces the conflict; `null` (unread, on a resync) proves nothing.
function resolveLiveDiskVerification(
  candidate: LiveDiskVerifyCandidate,
  matchesDisk: boolean | null,
  connectionId: string | undefined,
  consumeProvenance: boolean
): void {
  const { fileId, baseline, generation, operationId } = candidate
  if (liveDiskVerifyGeneration.get(fileId) !== generation) {
    return
  }
  liveDiskVerifyGeneration.delete(fileId)
  const state = useAppStore.getState()
  const file = candidate.paired
    ? candidate.paired(state.openFiles)
    : state.openFiles.find((candidateFile) => candidateFile.id === fileId)
  if (
    !file ||
    !file.isDirty ||
    file.externalMutation === 'changed' ||
    file.lastKnownDiskSignature !== baseline ||
    (operationId !== undefined && file.pendingSelfMoveEcho?.operationId !== operationId)
  ) {
    return
  }
  // Why: proactive post-commit verification leaves provenance for a later destination watcher event; a watcher-driven check consumes it.
  if (consumeProvenance) {
    state.clearSelfMoveEcho(fileId)
  }
  if (matchesDisk === false) {
    markFileChangedOnDisk(state, file, { connectionId, origin: 'live' })
  }
}

function scheduleDirtyTabDiskVerification(
  target: EditorExternalWatchTarget,
  file: OpenFile,
  opts: {
    expectedSelfWriteContent?: string | null
    operationId?: string
    consumeProvenance?: boolean
    resync?: boolean
    paired?: LiveDiskVerifyCandidate['paired']
  } = {}
): Promise<void> {
  const {
    expectedSelfWriteContent = null,
    operationId,
    consumeProvenance = false,
    resync = false
  } = opts
  const generation = ++liveDiskVerifyCounter
  liveDiskVerifyGeneration.set(file.id, generation)
  const candidate: LiveDiskVerifyCandidate = {
    paired: opts.paired,
    fileId: file.id,
    baseline: file.lastKnownDiskSignature,
    generation,
    operationId
  }
  const runtimeEnvironmentId = file.runtimeEnvironmentId?.trim() || target.runtimeEnvironmentId
  return readFileForEchoVerification(target, file, runtimeEnvironmentId)
    .then((result) => {
      const matchesDisk =
        !result.isBinary &&
        ((expectedSelfWriteContent !== null && result.content === expectedSelfWriteContent) ||
          (candidate.baseline !== undefined &&
            getDiskBaselineSignature(result.content) === candidate.baseline) ||
          // Why: the tab's own save can land before it rebaselines; that is not an external change.
          getRecentSelfWrite(file.filePath, runtimeEnvironmentId)?.content === result.content)
      resolveLiveDiskVerification(candidate, matchesDisk, target.connectionId, consumeProvenance)
    })
    .catch(() =>
      resolveLiveDiskVerification(
        candidate,
        resync ? null : false,
        target.connectionId,
        consumeProvenance
      )
    )
}

export function scheduleEditorChangedOnDiskMark(
  target: EditorExternalWatchTarget,
  notification: EditorExternalWatchNotification,
  fileIds: string[]
): void {
  if (fileIds.length === 0) {
    return
  }
  const state = useAppStore.getState()
  const notificationSelfWrite = getRecentSelfWrite(
    joinPath(notification.worktreePath, notification.relativePath),
    target.runtimeEnvironmentId
  )
  for (const fileId of fileIds) {
    const file = state.openFiles.find((candidate) => candidate.id === fileId)
    if (!file || !file.isDirty || file.externalMutation === 'changed') {
      continue
    }
    const runtimeEnvironmentId = file.runtimeEnvironmentId?.trim() || target.runtimeEnvironmentId
    const expectedSelfWriteContent =
      (getRecentSelfWrite(file.filePath, runtimeEnvironmentId) ?? notificationSelfWrite)?.content ??
      null
    // Verify disk differs from baseline or last save before labeling a metadata/xattr echo an external conflict.
    if (file.lastKnownDiskSignature === undefined && expectedSelfWriteContent === null) {
      liveDiskVerifyGeneration.delete(file.id)
      markFileChangedOnDisk(state, file, { connectionId: target.connectionId, origin: 'live' })
      continue
    }
    void scheduleDirtyTabDiskVerification(target, file, { expectedSelfWriteContent })
  }
}

/** Verifies destination echoes latched before a completed editor path rekey. */
export function verifyLatchedEditorMoveDestinations(
  worktreePath: string,
  connectionId: string | undefined,
  fileIds: readonly string[]
): void {
  const state = useAppStore.getState()
  const gated = fileIds.filter(
    (id) => state.openFiles.find((file) => file.id === id)?.pendingSelfMoveEcho
  )
  if (gated.length > 0) {
    scheduleEditorSelfMoveEchoVerification(
      { worktreeId: '', worktreePath, connectionId, runtimeEnvironmentId: null },
      gated,
      false
    )
  }
}

/** `resync`: a watch reconnect check, where a failed read leaves the tab to its guarded save. */
export function scheduleEditorSelfMoveEchoVerification(
  target: EditorExternalWatchTarget,
  fileIds: string[],
  consumeProvenance: boolean,
  resync = false
): void {
  const state = useAppStore.getState()
  for (const fileId of fileIds) {
    const file = state.openFiles.find((candidate) => candidate.id === fileId)
    if (!file || !file.isDirty || file.externalMutation === 'changed') {
      continue
    }
    void scheduleDirtyTabDiskVerification(target, file, {
      operationId: file.pendingSelfMoveEcho?.operationId,
      consumeProvenance,
      resync
    })
  }
}

const pendingResumes = new Map<string, OpenFile[][]>()

export async function verifyPairedDrafts(
  target: EditorExternalWatchTarget,
  snapshot: OpenFile[],
  drafts: OpenFile[]
): Promise<void> {
  const key = JSON.stringify([target.runtimeEnvironmentId, target.worktreeId])
  // Workers stop taking groups when the previous list is emptied.
  pendingResumes.get(key)?.splice(0)
  const queuedAt = liveDiskVerifyCounter
  const pathKey = (f: OpenFile): string => JSON.stringify([f.filePath, f.externalSshTargetId])
  const groups = Map.groupBy(drafts, pathKey)
  const pending = Array.from(groups.values())
  pendingResumes.set(key, pending)
  const verify = (view: OpenFile): Promise<void> | undefined => {
    const files = useAppStore.getState().openFiles
    const file = files === snapshot ? view : firstOpenFileById(files, view.id)
    if (
      !file?.isDirty ||
      file.externalMutation === 'changed' ||
      file.worktreeId !== target.worktreeId ||
      file.runtimeEnvironmentId?.trim() !== target.runtimeEnvironmentId ||
      (file !== view && pathKey(file) !== pathKey(view)) ||
      (liveDiskVerifyGeneration.get(view.id) ?? 0) > queuedAt
    ) {
      return
    }
    return scheduleDirtyTabDiskVerification(target, file, {
      operationId: file.pendingSelfMoveEcho?.operationId,
      resync: true,
      paired: (live) => (live === files ? file : firstOpenFileById(live, file.id))
    })
  }
  await forEachWithConcurrency(pending, 3, async (views) => {
    await Promise.all(views.map(verify))
  }).finally(() => {
    if (pendingResumes.get(key) === pending) {
      pendingResumes.delete(key)
    }
  })
}

export function scheduleSelfWriteAwareEditorExternalReload(
  target: EditorExternalWatchTarget,
  notification: EditorExternalWatchNotification,
  file: OpenFile,
  recentSelfWrite: RecentSelfWrite
): void {
  if (recentSelfWrite.content === null) {
    scheduleDebouncedEditorExternalReload(notification)
    return
  }
  const runtimeEnvironmentId = file.runtimeEnvironmentId ?? target.runtimeEnvironmentId
  // As of now: the watch has compared only these, not a tab that gets its first edit during the read.
  const reload = withoutUnsavedTabs(notification)
  // Self-write TTL proves recency only; compare content so newer agent writes within it still surface.
  void readFileForEchoVerification(target, file, runtimeEnvironmentId)
    .then((result) => {
      if (
        (result.isBinary || result.content !== recentSelfWrite.content) &&
        hasCleanExternalReloadTarget(notification)
      ) {
        clearSelfWrite(file.filePath, runtimeEnvironmentId)
        armExternalReload(reload)
      }
    })
    .catch(() => {
      if (hasCleanExternalReloadTarget(notification)) {
        clearSelfWrite(file.filePath, runtimeEnvironmentId)
        armExternalReload(reload)
      }
    })
}

function hasCleanExternalReloadTarget(notification: EditorExternalWatchNotification): boolean {
  const matching = getOpenFilesForExternalFileChange(useAppStore.getState().openFiles, notification)
  return matching.some((file) => !file.isDirty)
}
