import {
  editorFileHoldKey,
  pathMutationHoldKeys
} from '@/components/editor/autosave/editor-autosave-holds'
import {
  canAutoSaveOpenFile,
  notifyEditorExternalFileChange,
  requestEditorFileSave,
  requestEditorSaveQuiesce
} from '@/lib/editor/autosave/editor-autosave'
import { shownCombinedDiffSaves } from '@/components/editor/combined-diff/review-controls/shown-combined-diff-saves'
import { resolveEditorModelOwner } from '@/lib/editor/monaco/editor-model-owner'
import { useAppStore } from '@/store'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  getConnectionExecutionHostId,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import { isStageableStatusEntry } from '#shared/source-control/listing/source-control-discard-all-sequence'
import { getWorkingTreeAbsentPaths } from '../listing/working-tree-absent-paths'
import { saveEditorsInOtherWindows } from './save-editors-in-other-windows'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type GitPathMutationEditorScope = {
  worktreeId: string
  worktreePath: string
  repoTarget: RuntimeClientTarget | null
}

/** Names the host too: another window may resolve the same workspace to its copy on another host. */
export type StageEditorScope = Omit<GitPathMutationEditorScope, 'repoTarget'> & {
  runtimeEnvironmentId: string | null
  hostId: string | null
}

/**
 * Stage what the user sees: an unsaved edit must reach disk before git add reads it.
 * `all` is a stage Git scopes itself; files its capped listing hides are staged as they are on disk.
 * `includeStaged` also saves files whose only change is in the index, unless the listing is capped:
 * there, files that a saved `.gitignore` exposes would be staged unseen.
 */
export async function saveEditorsBeforeStage(
  scope: GitPathMutationEditorScope & { connectionId: string | undefined },
  stagedPaths: readonly string[] | 'all',
  { includeStaged = false } = {}
): Promise<boolean> {
  const state = useAppStore.getState()
  const entries = state.gitStatusByWorktree[scope.worktreeId] ?? []
  const savesStaged = includeStaged && !state.gitStatusHugeByWorktree[scope.worktreeId]
  const absentPaths = getWorkingTreeAbsentPaths(entries)
  const staged = stagedPaths === 'all' ? null : new Set(stagedPaths)
  const savedPaths = entries
    .filter(
      (entry) =>
        isStageableStatusEntry(entry) ||
        (savesStaged && entry.area === 'staged' && entry.status !== 'deleted')
    )
    .map((entry) => entry.path)
    .filter((path) => !absentPaths.has(path) && (staged === null || staged.has(path)))
  if (savedPaths.length === 0) {
    return false
  }
  const { worktreeId, worktreePath, repoTarget } = scope
  const runtimeEnvironmentId = repoTarget?.kind === 'environment' ? repoTarget.environmentId : null
  // From Git's own connection: a workspace id that two hosts share resolves to no host.
  const gitHostId = getConnectionExecutionHostId(scope.connectionId)
  const hostId =
    resolveEditorModelOwner({ worktreeId, runtimeEnvironmentId }, state).hostId ?? gitHostId
  const stageScope = { worktreeId, worktreePath, runtimeEnvironmentId, hostId }
  let savedIgnore = false
  for (const [saveSections, diff] of shownCombinedDiffSaves) {
    const owner = resolveEditorModelOwner(diff, state)
    if (
      diff.worktreeId === worktreeId &&
      owner.environmentId === runtimeEnvironmentId &&
      (runtimeEnvironmentId !== null || owner.hostId === gitHostId)
    ) {
      await saveSections(new Set(savedPaths), (path) => {
        savedIgnore ||= isIgnoreFile(path)
      })
    }
  }
  const local = await saveOwnEditors(stageScope, savedPaths)
  const remote = await saveEditorsInOtherWindows(stageScope, savedPaths)
  return savedIgnore || local || remote
}

const isIgnoreFile = (path: string): boolean => /(?:^|[\\/])\.gitignore$/i.test(path)

/** Saves this window's unsaved edits of these files. */
export async function saveOwnEditors(
  { worktreeId, worktreePath, runtimeEnvironmentId, hostId }: StageEditorScope,
  savedPaths: readonly string[]
): Promise<boolean> {
  const state = useAppStore.getState()
  // A deleted or renamed-away file keeps its draft in the tab, so the deletion is what gets staged.
  const dirtyFiles = state.openFiles.filter(
    (file) =>
      file.isDirty &&
      canAutoSaveOpenFile(file) &&
      file.externalMutation !== 'deleted' &&
      file.externalMutation !== 'renamed'
  )
  if (dirtyFiles.length === 0) {
    return false
  }
  const isOnAnotherHost = (file: OpenFile): boolean => {
    const fileHostId = file.externalSshTargetId
      ? toSshExecutionHostId(file.externalSshTargetId)
      : resolveEditorModelOwner(file, state).hostId
    return runtimeEnvironmentId === null && !!hostId && !!fileHostId && fileHostId !== hostId
  }
  // Same view match as autosave holds: every workspace's view of this physical file.
  const keys = new Set(
    savedPaths.flatMap((relativePath) => [
      ...pathMutationHoldKeys(
        state,
        { worktreeId, worktreePath, relativePath, runtimeEnvironmentId },
        dirtyFiles
      )
    ])
  )
  const fileByBuffer = new Map(
    dirtyFiles
      .filter((file) => keys.has(editorFileHoldKey(state, file)) && !isOnAnotherHost(file))
      .map((file) => [editorBufferIdOfView(state, file.id), file])
  )
  let savedIgnore = false
  for (const file of fileByBuffer.values()) {
    await requestEditorFileSave({ fileId: file.id, beforeStage: true })
    savedIgnore ||= isIgnoreFile(file.filePath)
  }
  return savedIgnore
}

/**
 * Lands pending autosaves and holds autosave for every path while Git runs, so Git sees what the
 * editor shows and a delayed write cannot recreate a discarded edit; then reloads every held path.
 */
export async function runGitPathMutationWithEditorsHeld<T>(
  { worktreeId, worktreePath, repoTarget }: GitPathMutationEditorScope,
  filePaths: readonly string[],
  mutate: () => Promise<T>
): Promise<T> {
  const runtimeEnvironmentId = repoTarget?.kind === 'environment' ? repoTarget.environmentId : null
  const editorTarget = { worktreeId, worktreePath, runtimeEnvironmentId }
  const quiesced = await Promise.allSettled(
    filePaths.map((relativePath) => requestEditorSaveQuiesce({ ...editorTarget, relativePath }))
  )
  const releases = quiesced.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : []
  )
  try {
    // If any path cannot quiesce, skip Git entirely; finally releases the holds already acquired.
    const failed = quiesced.find((result) => result.status === 'rejected')
    if (failed) {
      throw failed.reason
    }
    const result = await mutate()
    // Unchanged paths are safe to notify: the external-change handler keeps dirty buffers.
    for (const relativePath of filePaths) {
      notifyEditorExternalFileChange({ ...editorTarget, relativePath })
    }
    return result
  } finally {
    for (const release of releases) {
      release()
    }
  }
}
