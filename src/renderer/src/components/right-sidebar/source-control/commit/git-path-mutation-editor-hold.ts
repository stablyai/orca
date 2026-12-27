import {
  editorFileHoldKey,
  pathMutationHoldKeys
} from '@/components/editor/autosave/editor-autosave-holds'
import {
  notifyEditorExternalFileChange,
  requestEditorFileSave,
  requestEditorSaveQuiesce
} from '@/lib/editor/autosave/editor-autosave'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type GitPathMutationEditorScope = {
  worktreeId: string
  worktreePath: string
  repoTarget: RuntimeClientTarget | null
}

/** Stage what the user sees: an unsaved edit must reach disk before git add reads it. */
export async function saveEditorsBeforeStage(
  { worktreeId, worktreePath, repoTarget }: GitPathMutationEditorScope,
  filePaths: readonly string[]
): Promise<void> {
  const state = useAppStore.getState()
  const dirtyFiles = state.openFiles.filter((file) => file.isDirty)
  if (dirtyFiles.length === 0) {
    return
  }
  const runtimeEnvironmentId = repoTarget?.kind === 'environment' ? repoTarget.environmentId : null
  // Same view match as autosave holds: every workspace's view of this physical file, not another host's.
  const keys = new Set(
    filePaths.flatMap((relativePath) => [
      ...pathMutationHoldKeys(state, {
        worktreeId,
        worktreePath,
        relativePath,
        runtimeEnvironmentId
      })
    ])
  )
  await Promise.all(
    dirtyFiles
      .filter((file) => keys.has(editorFileHoldKey(state, file)))
      .map((file) => requestEditorFileSave({ fileId: file.id }))
  )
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
