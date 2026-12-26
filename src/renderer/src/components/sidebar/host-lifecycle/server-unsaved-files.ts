import { flushRemovalPendingEdits } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import { heldDraftEntries } from '@/runtime/workspace-layout/server/held-draft-entries'
import { useAppStore } from '@/store'
import { isRelayedThroughAny } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

/** Keys of the server's files with unsaved text: in this window's tabs, or stored for any window; incomplete when the stored ones could not be read. */
export async function listServerUnsavedFiles(
  environmentId: string
): Promise<{ files: Set<string>; isComplete: boolean }> {
  const state = useAppStore.getState()
  const machine = new Set([environmentId])
  // Removing a server removes the WSL hosts reached through it too.
  const isRemovedWithIt = (id: string | null | undefined): id is string =>
    typeof id === 'string' && (id === environmentId || isRelayedThroughAny(id, machine))
  flushRemovalPendingEdits(
    state,
    state.openFiles
      .filter((file) => isRemovedWithIt(file.runtimeEnvironmentId))
      .map((file) => file.id)
  )
  const saved = useAppStore.getState()
  const environmentIds = [
    ...saved.openFiles,
    ...Object.values(saved.strandedEditorDrafts).flat()
  ].map((file) => file.runtimeEnvironmentId)
  const held = [...new Set(environmentIds.filter(isRemovedWithIt))].flatMap((id) => [
    ...heldDraftEntries(saved, id).drafts.keys()
  ])
  try {
    const stored = await window.api.session.listUnsavedServerFiles?.(environmentId)
    return { files: new Set([...held, ...(stored ?? [])]), isComplete: true }
  } catch (error) {
    console.warn('[editor] listing stored unsaved files of a server failed', error)
    return { files: new Set(held), isComplete: false }
  }
}
