import {
  notifyEditorExternalFileChange,
  requestEditorSaveQuiesce
} from '@/components/editor/autosave/editor-autosave'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type GitPathMutationEditorScope = {
  worktreeId: string
  worktreePath: string
  repoTarget: RuntimeClientTarget | null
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
    try {
      return await mutate()
    } finally {
      // Git can change some paths before failing. The external-change handler keeps dirty buffers.
      for (const relativePath of filePaths) {
        notifyEditorExternalFileChange({ ...editorTarget, relativePath })
      }
    }
  } finally {
    for (const release of releases) {
      release()
    }
  }
}
