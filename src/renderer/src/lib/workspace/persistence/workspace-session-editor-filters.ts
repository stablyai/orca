import type { WorkspaceVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { SessionRelevantField } from './workspace-session'

/** Keep only valid persisted tab types, returning the input map directly when nothing is dropped. */
export function filterPersistedActiveTabTypes(
  activeTabTypeByWorktree: Record<string, WorkspaceVisibleTabType>,
  persistedActiveFileIdByWorktree: Record<string, string>
): Record<string, WorkspaceVisibleTabType> {
  let filtered: Record<string, WorkspaceVisibleTabType> | null = null
  for (const worktreeId in activeTabTypeByWorktree) {
    if (!Object.hasOwn(activeTabTypeByWorktree, worktreeId)) {
      continue
    }
    const tabType = activeTabTypeByWorktree[worktreeId]!
    const keep = tabType !== 'editor' || Boolean(persistedActiveFileIdByWorktree[worktreeId])
    if (!keep) {
      if (!filtered) {
        filtered = {}
        for (const prevKey in activeTabTypeByWorktree) {
          if (prevKey === worktreeId) {
            break
          }
          if (Object.hasOwn(activeTabTypeByWorktree, prevKey)) {
            filtered[prevKey] = activeTabTypeByWorktree[prevKey]!
          }
        }
      }
      continue
    }
    if (filtered) {
      filtered[worktreeId] = tabType
    }
  }
  return filtered ?? activeTabTypeByWorktree
}

type EditorSessionOutput = Pick<
  WorkspaceSessionState,
  | 'openFilesByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'markdownFrontmatterVisible'
>

const EDITOR_OUTPUT_INPUTS: readonly [
  keyof EditorSessionOutput,
  readonly SessionRelevantField[]
][] = [
  ['openFilesByWorktree', ['openFiles', 'editorDrafts', 'strandedEditorDrafts']],
  ['activeFileIdByWorktree', ['openFiles', 'activeFileIdByWorktree']],
  ['activeTabTypeByWorktree', ['openFiles', 'activeFileIdByWorktree', 'activeTabTypeByWorktree']],
  ['markdownFrontmatterVisible', ['openFiles', 'markdownFrontmatterVisible']]
]

/** Copy only the editor session outputs whose source inputs actually changed. */
export function assignChangedEditorSessionFields(
  patch: WorkspaceSessionPatch,
  editorData: EditorSessionOutput,
  changed: ReadonlySet<SessionRelevantField>
): void {
  for (const [outputKey, inputFields] of EDITOR_OUTPUT_INPUTS) {
    if (inputFields.some((field) => changed.has(field))) {
      Reflect.set(patch, outputKey, editorData[outputKey])
    }
  }
}
