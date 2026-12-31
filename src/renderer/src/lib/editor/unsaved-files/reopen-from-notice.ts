import { toast } from 'sonner'
import { reopenPlaces } from './stranded-draft-workspace'
import { translate } from '@/i18n/i18n'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { useAppStore } from '@/store/index'
import { holdsText, isSameUnsavedText } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { reportReopenedTexts } from './reopened-text-report'
import { holdTextsBeingReopened, isReopened } from './reopened-texts'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'

/** Shows a text's workspace, not as the user's own switch: that would start a stopped distro. */
export function showWorkspaceOfText(worktreeId: string, hostId?: ExecutionHostId): void {
  runAsAutomaticWorkspaceOpen(() =>
    revealWorkspaceSurface(useAppStore.getState(), worktreeId, undefined, hostId)
  )
}

/** Opens each text in another workspace of its project, else in the active one, and shows where; returns the texts that no workspace took. */
async function reopenAndShow(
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
        show = () => worktreeId && showWorkspaceOfText(worktreeId, hostId)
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
  return failed
}

/** The saved copies of texts that now have files of their own go. */
function settleKeptTexts(reopened: readonly PersistedOpenFile[]): void {
  const { strandedEditorDrafts, settleRecoveredStrandedEditorDrafts } = useAppStore.getState()
  settleRecoveredStrandedEditorDrafts(
    new Set(
      Object.values(strandedEditorDrafts)
        .flat()
        .filter((kept) =>
          kept.workspaceMissing
            ? reopened.some((file) => isSameUnsavedText(file, kept))
            : isReopened(kept) && holdsText(new Set(reopened), kept)
        )
    )
  )
}

const reopenFailedMessage = (): string =>
  translate(
    'components.workspace.delete.unsavedEdits.reopenFailed',
    "Some files couldn't be reopened. Open a workspace and try Reopen again."
  )

/** Reopens a notice's texts; only those that are open let go of their saved copies. Returns the others. */
export async function reopenFromNotice(
  asked: readonly ClosedUnsavedFile[],
  reopen: Parameters<typeof reopenAndShow>[1],
  failedMessage = reopenFailedMessage
): Promise<readonly ClosedUnsavedFile[]> {
  const release = holdTextsBeingReopened(asked.flatMap(({ draft }) => draft ?? []))
  const failed = await reopenAndShow(asked, reopen)
  const reopened = asked.flatMap((file) =>
    file.draft && !failed.includes(file) ? [file.draft] : []
  )
  settleKeptTexts(reopened)
  reportReopenedTexts(reopened)
  release()
  if (failed.length > 0) {
    // Its workspace may be back by now: a new object makes the recovery look again.
    useAppStore.setState(({ strandedEditorDrafts }) => ({
      strandedEditorDrafts: { ...strandedEditorDrafts }
    }))
    toast.error(failedMessage())
  }
  return failed
}
