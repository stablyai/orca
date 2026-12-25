// Which texts an older WSL move left on this computer are worth offering, and opening them.
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { strandedDraftWorkspace } from '@/components/editor/model-lifetime/retention/stranded-draft-workspace'
import { reopenClosedUnsavedFiles } from '@/components/editor/model-lifetime/retention/closed-unsaved-files-toast'
import { saveOpenDraftsNow } from '@/lib/workspace/persistence/open-draft-save'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { unsavedDraftFiles } from '../../../../shared/workspace-session/repeated-editor-files'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'

export const KEPT_EDITS_PER_OPEN = 10
const CONCURRENT_READS = 4

/** What this start already knows; the sidebar section unmounts the card when it collapses. */
export const keptEditsThisStart = { isLater: false, compared: new Map<string, boolean>() }

export function isKeptEditHostConnected(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  environmentId: string
): boolean {
  return (
    runtimeHostConnectionStateForEntry(
      runtimeHostStatusEntry(state.runtimeStatusByEnvironmentId, environmentId)
    ) === 'connected'
  )
}

/** Unsaved texts a tab here holds, or that recovery is about to open. */
function heldTexts(state: AppState): Set<string | undefined> {
  return new Set([
    ...state.openFiles.map((file) => state.editorDrafts[file.id]),
    ...Object.values(state.strandedEditorDrafts).flatMap((files) =>
      unsavedDraftFiles(files).map((file) => file.dirtyDraftContent)
    )
  ])
}

/** Null while the host cannot be asked: known, but not connected. */
async function isWorthOffering({ environmentId, file }: WslMoveKeptEdit): Promise<boolean | null> {
  const isOnMovedHost =
    file.externalSshTargetId === undefined && file.runtimeEnvironmentId === environmentId
  const isKnownHost = useAppStore
    .getState()
    .runtimeEnvironments.some(({ id }) => id === environmentId)
  if (!isOnMovedHost || !isKnownHost) {
    return true
  }
  if (!isKeptEditHostConnected(useAppStore.getState(), environmentId)) {
    return null
  }
  try {
    const onDisk = await callRuntimeRpc(
      { kind: 'environment', environmentId },
      'files.read',
      { worktree: toRuntimeWorktreeSelector(file.worktreeId), relativePath: file.relativePath },
      // Nobody asked for this read, so it must not wake the host or count as its use.
      { timeoutMs: 15_000, background: true, wake: false }
    )
    return onDisk.truncated || onDisk.content !== file.dirtyDraftContent
  } catch {
    // An answer without the file (deleted, renamed) leaves the text worth offering.
    return isKeptEditHostConnected(useAppStore.getState(), environmentId) ? true : null
  }
}

/** `compared` keeps each answer for this start, so a reconnect only asks about the rest. */
export async function keptEditsToOffer(
  edits: readonly WslMoveKeptEdit[],
  compared: Map<string, boolean>
): Promise<WslMoveKeptEdit[]> {
  const before = useAppStore.getState()
  const answered = new Set(before.settings?.wslMoveKeptEditsAnswered)
  const held = heldTexts(before)
  const open = edits.filter(
    ({ id, file }) => !answered.has(id) && !held.has(file.dirtyDraftContent)
  )
  const verdicts = await mapWithConcurrency(open, CONCURRENT_READS, async (edit) => {
    const verdict = compared.get(edit.id) ?? (await isWorthOffering(edit))
    if (verdict !== null) {
      compared.set(edit.id, verdict)
    }
    return verdict === true
  })
  return open.filter((_, index) => verdicts[index])
}

/** Hides the texts for good, or rejects when that is not saved; the saved copies stay. */
export function answerKeptEdits(edits: readonly WslMoveKeptEdit[]): Promise<void> {
  const { settings, updateSettingsOrThrow } = useAppStore.getState()
  const answered = new Set(settings?.wslMoveKeptEditsAnswered)
  edits.forEach(({ id }) => answered.add(id))
  return updateSettingsOrThrow({ wslMoveKeptEditsAnswered: [...answered] })
}

/**
 * Opens the first texts as new files; false when one could not be opened, rejects when the texts
 * could not be listed again or the answer is not saved.
 */
export async function openKeptEdits(edits: readonly WslMoveKeptEdit[]): Promise<boolean> {
  // One handed over to its host since it was offered would open twice.
  const listed = new Set((await window.api.wslMove.listKeptEdits()).map(({ id }) => id))
  const batch = edits.filter(({ id }) => listed.has(id)).slice(0, KEPT_EDITS_PER_OPEN)
  const state = useAppStore.getState()
  const held = heldTexts(state)
  // One opened before whose answer was not saved must not open twice.
  const missing = batch.filter(({ file }) => !held.has(file.dirtyDraftContent))
  const files = new Map<ClosedUnsavedFile, WslMoveKeptEdit>(
    missing.map((edit) => {
      // By the host the project moved to: the file itself can be another host's.
      const workspace = strandedDraftWorkspace(state, edit.file.worktreeId, {
        runtimeEnvironmentId: edit.environmentId
      })
      return [
        {
          fileId: edit.id,
          filePath: edit.file.filePath,
          content: edit.file.dirtyDraftContent ?? '',
          ...(typeof workspace === 'string' ? {} : { workspace })
        },
        edit
      ]
    })
  )
  const refused = await reopenClosedUnsavedFiles([...files.keys()], { asDirtyDrafts: true })
  const failed = new Set(refused.map((file) => files.get(file)))
  // An answered text is never offered again, so its new copy has to be kept first.
  await saveOpenDraftsNow()
  await answerKeptEdits(batch.filter((edit) => !failed.has(edit)))
  return failed.size === 0
}
