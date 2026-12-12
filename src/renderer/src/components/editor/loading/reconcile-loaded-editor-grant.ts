import { useAppStore } from '@/store/index'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import type { FileContent } from './editor-panel-content-types'

/**
 * Reconciles the tab's grant and read-only state after a read settles, returning the effective
 * `FileContent` (including `byteSource` for binary viewers and `readOnly` for read-only grants).
 */
export function reconcileLoadedEditorFileGrant(args: {
  fileId: string
  readArgs: RuntimeFileReadArgs
  readGrantId: string | undefined
  readGrantReadOnly: boolean
  result: FileContent
}): { effectiveResult: FileContent; loaded: FileContent } {
  const { fileId, readArgs, readGrantId, readGrantReadOnly, result } = args
  const servedGrantId = result.terminalArtifactGrantId
  const state = useAppStore.getState()
  const tabGrantId = state.openFiles.find((file) => file.id === fileId)?.terminalArtifactGrantId
  // Why: the read renews a lapsed grant; keep the tab on it, as a save that renews one does. A
  // read-only copy stays off the tab, as a read-only grant does, so the next read still says so.
  if (
    servedGrantId &&
    !result.readOnly &&
    !readGrantReadOnly &&
    tabGrantId === readGrantId &&
    tabGrantId &&
    servedGrantId !== tabGrantId
  ) {
    state.setTerminalArtifactGrant(fileId, servedGrantId)
  }
  if (readGrantReadOnly) {
    state.markCleanFileReadOnly(fileId)
  }
  // Why: a bytes custom editor pages a binary file on the same route, a granted one through the grant that served it.
  const byteSource = result.isBinary
    ? servedGrantId
      ? { ...readArgs, terminalArtifactGrantId: servedGrantId }
      : readArgs
    : null
  const effectiveResult =
    readGrantReadOnly && !result.readOnly ? { ...result, readOnly: true as const } : result
  const loaded = byteSource ? { ...effectiveResult, byteSource } : effectiveResult
  return { effectiveResult, loaded }
}
