import { savedMarkdownPreviewViews } from '../../../../../../shared/workspace-layout/editor-tabs/saved-markdown-preview-view'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { migrateEditorFileId } from '../file-ids/hydrated-editor-file-ids'
import {
  buildRestoredPullRequestOpenFile,
  legacyPullRequestOwnerHost,
  pullRequestTabWorktreeId
} from '../tabs/editor-tab-content-type'
import { openFileOfLayoutEditorView } from '../tabs/open-file-layout-view'
import type { OpenFile } from '../types/open-file'

/** Append the open files only a saved tab names (PRs, markdown previews); returns their ids by workspace. */
export function restoreTabBackedOpenFiles(args: {
  session: WorkspaceSessionState
  restoresWorkspace: (worktreeId: string) => boolean
  migrations: Record<string, Map<string, string>>
  openFiles: OpenFile[]
  usedOpenFileIds: Set<string>
}): Map<string, Set<string>> {
  const { session, migrations, openFiles, usedOpenFileIds } = args
  const placedIdsByWorkspace = new Map<string, Set<string>>()
  for (const [worktreeId, tabs] of Object.entries(session.unifiedTabs ?? {})) {
    if (!args.restoresWorkspace(worktreeId)) {
      continue
    }
    const previewViews = savedMarkdownPreviewViews(
      tabs,
      worktreeId,
      session.openFilesByWorktree?.[worktreeId]
    )
    for (const tab of tabs) {
      const previewView = previewViews?.[tab.id]
      if (tab.contentType !== 'pull-request' && !previewView) {
        continue
      }
      const placed = placedIdsByWorkspace.get(worktreeId) ?? new Set<string>()
      placed.add(tab.entityId)
      placedIdsByWorkspace.set(worktreeId, placed)
      if (usedOpenFileIds.has(tab.entityId)) {
        continue
      }
      usedOpenFileIds.add(tab.entityId)
      if (previewView) {
        const file = openFileOfLayoutEditorView(previewView, { ...tab, worktreeId })
        const sourceFileId = migrateEditorFileId(
          migrations,
          worktreeId,
          file.markdownPreviewSourceFileId
        )
        openFiles.push({
          ...file,
          ...(sourceFileId ? { markdownPreviewSourceFileId: sourceFileId } : {})
        })
        continue
      }
      const ownerWorktreeId = pullRequestTabWorktreeId(tab.entityId, worktreeId)
      openFiles.push(
        buildRestoredPullRequestOpenFile(
          tab.entityId,
          ownerWorktreeId,
          tab.label,
          tab.sourceControlOwnerHostId ??
            (ownerWorktreeId === worktreeId
              ? legacyPullRequestOwnerHost(tab.executionHostId)
              : undefined)
        )
      )
    }
  }
  return placedIdsByWorkspace
}
