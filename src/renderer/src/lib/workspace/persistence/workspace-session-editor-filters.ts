import type { WorkspaceVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'

/** Keep only valid persisted tab types, returning the input map directly when nothing is dropped. */
export function filterPersistedActiveTabTypes(
  activeTabTypes: Record<string, WorkspaceVisibleTabType>,
  persistedFileIds: Record<string, string>
): Record<string, WorkspaceVisibleTabType> {
  let filtered: Record<string, WorkspaceVisibleTabType> | null = null
  for (const worktreeId in activeTabTypes) {
    if (!Object.hasOwn(activeTabTypes, worktreeId)) {
      continue
    }
    const tabType = activeTabTypes[worktreeId]!
    const keep = tabType !== 'editor' || Boolean(persistedFileIds[worktreeId])
    if (!keep) {
      if (!filtered) {
        filtered = {}
        for (const prevKey in activeTabTypes) {
          if (prevKey === worktreeId) {
            break
          }
          if (Object.hasOwn(activeTabTypes, prevKey)) {
            filtered[prevKey] = activeTabTypes[prevKey]!
          }
        }
      }
      continue
    }
    if (filtered) {
      filtered[worktreeId] = tabType
    }
  }
  return filtered ?? activeTabTypes
}

type EditorSessionOutput = Pick<
  WorkspaceSessionState,
  | 'openFilesByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'markdownFrontmatterVisible'
>

type EditorSessionFieldFlags = Record<keyof EditorSessionOutput, boolean>

/** Copy only the editor session outputs whose source inputs actually changed. */
export function assignSelectedEditorSessionFields(
  patch: WorkspaceSessionPatch,
  editorData: EditorSessionOutput,
  include: EditorSessionFieldFlags
): void {
  const flags: Readonly<Record<string, boolean>> = include
  for (const [key, value] of Object.entries(editorData)) {
    if (flags[key] === true) {
      Reflect.set(patch, key, value)
    }
  }
}
