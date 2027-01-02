import { followsWorkingFileMove } from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import { useAppStore } from '@/store'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { EditorExternalWatchBatchPathIndex } from '@/components/editor/external-changes/editor-external-watch-path-index'
import {
  canAutoSaveOpenFile,
  isExternalReloadableEditorTab
} from '@/lib/editor/autosave/editor-autosave'
import { forgetCombinedDiffViewBodiesForWorktree } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { isActiveMoveSourcePath } from '@/lib/editor/file-operations/editor-path-move-inflight'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import {
  PATH_EXISTENCE_BATCH_MAX,
  type PathExistenceResult
} from '#shared/file-access/path-existence-batch'
import {
  getLocalWindowsWslAliasOption,
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from '@/lib/editor/external-changes/watching/editor-external-watch-targets'
import {
  scheduleDebouncedEditorExternalReload,
  scheduleEditorChangedOnDiskMark,
  scheduleEditorSelfMoveEchoVerification,
  verifyPairedDrafts,
  type EditorExternalWatchNotification
} from './editor-external-watch-disk-verification'

// Why: an existence answer is stale once a newer probe or watch event for that tab arrives.
const probeGenerationByFileId = new Map<string, number>()
let probeGenerationSeq = 0

function claimProbeGeneration(fileId: string): number {
  probeGenerationSeq += 1
  probeGenerationByFileId.set(fileId, probeGenerationSeq)
  return probeGenerationSeq
}

/** Drops pending existence answers for tabs this watch batch touched. */
export function supersedeOverflowProbesForBatch(
  batchPaths: EditorExternalWatchBatchPathIndex,
  openFiles: readonly OpenFile[]
): void {
  if (probeGenerationByFileId.size === 0) {
    return
  }
  const touched = new Set(batchPaths.deletedOpenEditors.map(({ file }) => file.id))
  for (const file of batchPaths.caseOnlyRenamedEditors) {
    touched.add(file.id)
  }
  for (const { file } of batchPaths.openEditorsBelowDeletedFolders) {
    touched.add(file.id)
  }
  for (const change of batchPaths.changes) {
    for (const file of batchPaths.matchingOpenFiles(change)) {
      touched.add(file.id)
    }
  }
  for (const file of openFiles) {
    if (probeGenerationByFileId.has(file.id) && batchPaths.matchesCreateOrUpdate(file)) {
      touched.add(file.id)
    }
  }
  // Why: the pending probe's generation can never match again, so its completion no longer owns an entry to delete.
  for (const fileId of touched) {
    probeGenerationByFileId.delete(fileId)
  }
}

/** The tabs that save the working file; a Markdown preview shows it too, but its source carries the mark. */
export function takesDeletedMark(file: OpenFile): boolean {
  return file.mode !== 'markdown-preview' && followsWorkingFileMove(file)
}

type OverflowTarget = Pick<EditorExternalWatchTarget, 'worktreeId' | 'worktreePath'> &
  Partial<
    Pick<
      EditorExternalWatchTarget,
      'connectionId' | 'runtimeEnvironmentId' | 'allowLocalWindowsWslAliases'
    >
  >

type EditTabProbe = {
  fileId: string
  generation: number
  filePath: string
  runtimeEnvironmentId: string | null | undefined
  notification: EditorExternalWatchNotification
}

function claimEditTabProbe(
  file: OpenFile,
  notification: EditorExternalWatchNotification
): EditTabProbe {
  return {
    fileId: file.id,
    generation: claimProbeGeneration(file.id),
    filePath: file.filePath,
    runtimeEnvironmentId: file.runtimeEnvironmentId,
    notification
  }
}

function notificationFor(target: OverflowTarget, file: OpenFile): EditorExternalWatchNotification {
  return {
    worktreeId: target.worktreeId,
    worktreePath: target.worktreePath,
    relativePath: file.relativePath,
    connectionId: target.connectionId,
    runtimeEnvironmentId: target.runtimeEnvironmentId ?? null,
    ...getLocalWindowsWslAliasOption(target)
  }
}

const openFilesByWorktree = new WeakMap<readonly OpenFile[], Map<string, OpenFile[]>>()

function openFilesForWorktree(
  openFiles: readonly OpenFile[],
  worktreeId: string
): readonly OpenFile[] {
  let byWorktree = openFilesByWorktree.get(openFiles)
  if (!byWorktree) {
    byWorktree = new Map()
    for (const file of openFiles) {
      const list = byWorktree.get(file.worktreeId)
      if (list) {
        list.push(file)
      } else {
        byWorktree.set(file.worktreeId, [file])
      }
    }
    openFilesByWorktree.set(openFiles, byWorktree)
  }
  return byWorktree.get(worktreeId) ?? []
}

/** Overflow reloads clean workspace tabs; reconnect resync also probes deletions, while event-storm overflow avoids per-tab probe fan-out. */
export function reconcileEditorTabsAfterOverflow(target: OverflowTarget, resync: boolean): void {
  if (resync) {
    // Invalidate bodies for unmounted combined diffs too, before remount can replay stale cached content.
    forgetCombinedDiffViewBodiesForWorktree(target.worktreeId)
  }
  const state = useAppStore.getState()
  const paired: OpenFile[] | undefined = resync && target.runtimeEnvironmentId ? [] : undefined
  const probes: EditTabProbe[] = []
  for (const file of openFilesForWorktree(state.openFiles, target.worktreeId)) {
    if (
      getOpenFileRuntimeOwner(file) !== (target.runtimeEnvironmentId ?? null) ||
      !isExternalReloadableEditorTab(file)
    ) {
      continue
    }
    // Why: compare dirty tabs asynchronously; autosave stays free to run its own guarded check.
    if (file.isDirty) {
      if (paired) {
        paired.push(file)
      } else if (resync) {
        scheduleEditorSelfMoveEchoVerification(
          {
            ...target,
            connectionId: target.connectionId,
            runtimeEnvironmentId: target.runtimeEnvironmentId ?? null
          },
          [file.id],
          false,
          true
        )
      }
      continue
    }
    const notification = notificationFor(target, file)
    if (!takesDeletedMark(file) || !resync) {
      // Why: this reload is newer than any pending resync probe for the tab.
      probeGenerationByFileId.delete(file.id)
      if (file.externalMutation) {
        state.setExternalMutation(file.id, null)
      }
      scheduleDebouncedEditorExternalReload(notification)
      continue
    }
    probes.push(claimEditTabProbe(file, notification))
  }
  if (paired && target.runtimeEnvironmentId) {
    const { connectionId, runtimeEnvironmentId } = target
    const owner = { ...target, connectionId, runtimeEnvironmentId }
    void verifyPairedDrafts(owner, state.openFiles, paired)
  }
  if (probes.length > 0) {
    void reloadEditTabsUnlessGone(target, probes)
  }
}

async function probeEditTabs(
  target: OverflowTarget,
  probes: readonly EditTabProbe[]
): Promise<readonly PathExistenceResult[] | null> {
  const owner = getRuntimeTargetForFileOwner(
    useAppStore.getState(),
    target.worktreeId,
    probes[0].runtimeEnvironmentId
  )
  if (!owner) {
    return null
  }
  const context = {
    target: owner,
    worktreeId: target.worktreeId,
    worktreePath: target.worktreePath,
    connectionId: target.connectionId
  }
  const paths = probes.map((probe) => probe.filePath)
  // Why: the host rejects a batch above its limit outright, which would reload every tab.
  const chunks: string[][] = []
  for (let start = 0; start < paths.length; start += PATH_EXISTENCE_BATCH_MAX) {
    chunks.push(paths.slice(start, start + PATH_EXISTENCE_BATCH_MAX))
  }
  try {
    const results = await Promise.all(
      chunks.map((chunk) =>
        // Why: a whole-request "not found" (worktree re-pairing) must never mark every tab deleted.
        runtimePathsExist(context, chunk, undefined, { codedAbsenceOnly: true })
      )
    )
    return results.flat()
  } catch {
    // Why: a failed probe cannot prove absence; reload as before.
    return null
  }
}

/** Hands each probe answer to `settle` unless a newer probe or watch event for that tab superseded it. */
async function settleEditTabProbes(
  target: OverflowTarget,
  probes: readonly EditTabProbe[],
  settle: (live: OpenFile, row: PathExistenceResult | undefined, probe: EditTabProbe) => void
): Promise<void> {
  const results = await probeEditTabs(target, probes)
  const openFilesById = openFileIndex(useAppStore.getState().openFiles)
  probes.forEach((probe, index) => {
    if (probeGenerationByFileId.get(probe.fileId) !== probe.generation) {
      return
    }
    probeGenerationByFileId.delete(probe.fileId)
    const live = openFilesById.get(probe.fileId)
    if (live) {
      settle(live, results?.[index], probe)
    }
  })
}

export function hasPendingEditTabProbe(fileId: string): boolean {
  return probeGenerationByFileId.has(fileId)
}

/** Settles tabs below a deleted or created folder from disk: watchers report a moved folder only by its own path. */
export function settleTabsBelowChangedFolder(
  target: EditorExternalWatchTarget,
  files: readonly OpenFile[]
): void {
  // Why: without a per-path answer (older runtime, failed probe) the tab keeps what its own path's events said.
  settleTabsFromDisk(target, files, (row) => (row && 'exists' in row ? row.exists : undefined))
}

/** A delete plus a create in another letter case is a rename only where the volume folds case, which the tab's own path answers. */
export function settleCaseOnlyRenamedTabs(
  target: EditorExternalWatchTarget,
  files: readonly OpenFile[]
): void {
  // Why: Orca's own move rekeys the tab; its old spelling's answer says nothing about the moved tab.
  const settled = files.filter(
    (file) => !isActiveMoveSourcePath(target.worktreeId, target.runtimeEnvironmentId, file.filePath)
  )
  // Why: without a per-path answer the tab's own delete event stands, as for any other deleted file.
  settleTabsFromDisk(target, settled, (row) => row !== undefined && 'exists' in row && row.exists)
}

function settleTabsFromDisk(
  target: EditorExternalWatchTarget,
  files: readonly OpenFile[],
  existsOnDisk: (row: PathExistenceResult | undefined) => boolean | undefined
): void {
  if (files.length === 0) {
    return
  }
  const probes = files.map((file) => claimEditTabProbe(file, notificationFor(target, file)))
  void settleEditTabProbes(target, probes, (live, row, probe) => {
    const exists = existsOnDisk(row)
    if (exists === undefined) {
      return
    }
    const state = useAppStore.getState()
    const isMarkedGone = live.externalMutation === 'deleted' || live.externalMutation === 'renamed'
    if (!exists) {
      if (!isMarkedGone && takesDeletedMark(live)) {
        state.setExternalMutation(live.id, 'deleted')
      }
      return
    }
    if (isMarkedGone) {
      state.setExternalMutation(live.id, null)
    }
    // Why: a different version may have moved into place; dirty tabs need the same disk check a file create gets.
    if (!live.isDirty) {
      scheduleDebouncedEditorExternalReload(probe.notification)
    } else if (canAutoSaveOpenFile(live)) {
      scheduleEditorChangedOnDiskMark(target, probe.notification, [live.id])
    }
  })
}

// Mark confirmed deletions instead of replacing last-known content with read errors.
async function reloadEditTabsUnlessGone(
  target: OverflowTarget,
  probes: readonly EditTabProbe[]
): Promise<void> {
  await settleEditTabProbes(target, probes, (live, row, probe) => {
    if (live.isDirty || !takesDeletedMark(live)) {
      return
    }
    const state = useAppStore.getState()
    if (row && 'exists' in row && !row.exists) {
      // Why: keep a rename mark; without watch events a rename and a delete look the same.
      if (live.externalMutation !== 'deleted' && live.externalMutation !== 'renamed') {
        state.setExternalMutation(live.id, 'deleted')
      }
      return
    }
    if (live.externalMutation) {
      state.setExternalMutation(live.id, null)
    }
    scheduleDebouncedEditorExternalReload(probe.notification)
  })
}
