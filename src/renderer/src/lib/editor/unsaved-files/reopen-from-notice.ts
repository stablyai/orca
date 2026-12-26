import { toast } from 'sonner'
import { reopenPlaces } from '@/components/editor/model-lifetime/retention/stranded-draft-workspace'
import { translate } from '@/i18n/i18n'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { useAppStore } from '@/store/index'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'

/** Opens each text in another workspace of its project, else in the active one, and shows where; returns the texts that no workspace took. */
export async function reopenFromNotice(
  asked: readonly ClosedUnsavedFile[],
  reopen: (files: readonly ClosedUnsavedFile[]) => Promise<readonly ClosedUnsavedFile[]>
): Promise<readonly ClosedUnsavedFile[]> {
  const failed: ClosedUnsavedFile[] = []
  let show: (() => void) | undefined
  for (const file of asked) {
    let isOpen = false
    for (const place of file.draft ? reopenPlaces(useAppStore.getState(), file.draft) : [{}]) {
      const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
      const worktreeId = place.workspace?.worktreeId ?? activeWorktreeId
      const hostId = place.workspace?.executionHostId ?? activeWorkspaceExecutionHostId ?? undefined
      isOpen = (await reopen([{ ...file, ...place }])).length === 0
      if (isOpen) {
        // Not as the user's own switch: that would start a stopped distro.
        show = () =>
          worktreeId &&
          runAsAutomaticWorkspaceOpen(() =>
            revealWorkspaceSurface(useAppStore.getState(), worktreeId, undefined, hostId)
          )
        break
      }
    }
    if (!isOpen) {
      failed.push(file)
    }
  }
  try {
    show?.()
  } catch (error) {
    // The texts are open: the caller must still let go of their saved copies.
    console.warn('[editor] could not show the workspace of a reopened file', error)
  }
  if (failed.length > 0) {
    toast.error(
      translate(
        'components.workspace.delete.unsavedEdits.reopenFailed',
        "Some files couldn't be reopened. Open a workspace and try Reopen again."
      )
    )
  }
  return failed
}
