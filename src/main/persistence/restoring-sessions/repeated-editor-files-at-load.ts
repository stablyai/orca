import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { foldRepeatedEditorFiles } from '../../../shared/workspace-session/repeated-editor-files'
import { repairRestoredSessions } from './tab-terminal-pane-binding-repair'

/** Older builds could save one file twice; main keeps a single draft per file and would drop the other (#28302). */
export function foldRepeatedEditorFilesAtLoad(state: PersistedState): PersistedState {
  return repairRestoredSessions(state, (session) => {
    const saved = Object.entries(session.openFilesByWorktree ?? {})
    const folded = saved.map(([key, files]) => [key, foldRepeatedEditorFiles(files)] as const)
    return folded.some(([, files], index) => files !== saved[index]![1])
      ? { ...session, openFilesByWorktree: Object.fromEntries(folded) }
      : session
  })
}
