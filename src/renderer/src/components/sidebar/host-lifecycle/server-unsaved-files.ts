import { flushRemovalPendingEdits } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import { heldDraftEntries } from '@/runtime/workspace-layout/server/held-draft-entries'
import { useAppStore } from '@/store'

/** Keys of the server's files with unsaved text: in this window's tabs, or stored for any window. */
export async function listServerUnsavedFiles(environmentId: string): Promise<Set<string>> {
  const state = useAppStore.getState()
  flushRemovalPendingEdits(
    state,
    state.openFiles
      .filter((file) => file.runtimeEnvironmentId === environmentId)
      .map((file) => file.id)
  )
  const held = heldDraftEntries(useAppStore.getState(), environmentId).drafts.keys()
  try {
    const stored = await window.api.session.listUnsavedServerFiles?.(environmentId)
    return new Set([...held, ...(stored ?? [])])
  } catch (error) {
    console.warn('[editor] listing stored unsaved files of a server failed', error)
    return new Set(held)
  }
}
