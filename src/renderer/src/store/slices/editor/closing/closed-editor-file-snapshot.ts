import type { OpenFile } from '../types/open-file'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { markdownDropTabScope } from '../tabs/markdown-drop-tab-scope'

export function closedEditorFileSnapshot(
  closedFile: OpenFile,
  tabsByWorktree?: Record<string, Tab[]>
) {
  const { id: _id, isDirty: _dirty, mirroredFromRuntimeSession: _mirrored, ...snap } = closedFile
  if (closedFile.mode === 'markdown-preview' && !snap.markdownDropReadScope) {
    const tab = Object.values(tabsByWorktree ?? {})
      .flat()
      .find((entry) => entry.entityId === closedFile.id)
    const scope = tab && markdownDropTabScope(tab.worktreeId, tab.id)
    if (scope) return { ...snap, markdownDropReadScope: scope }
  }
  return snap
}
