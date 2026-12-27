import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { editorTabShowsFile } from '../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { openFileOfLayoutEditorView } from '../../slices/editor/tabs/open-file-layout-view'
import type { OpenFile } from '../../slices/editor/types/open-file'
import { editorTabLabelOf } from '../../slices/editor/tabs/editor-tab-label'
import {
  legacyPullRequestOwnerHost,
  buildRestoredPullRequestFrameFile,
  defaultPullRequestTabLabel,
  isEditorTabContentType
} from '../../slices/editor/tabs/editor-tab-content-type'
import type { EditorTabView } from '../../../../../shared/editor/views/editor-tab-view-types'
import type { WorkspaceLayoutCache } from '../workspace-layout-cache'

export const frameEditorFileKey = (worktreeId: string, fileId: string): string =>
  `${worktreeId}\0${fileId}`

export type FramedViewFile = { view: EditorTabView; file: OpenFile }

/** Each editor tab's open file as its frame's view rebuilds it, by workspace and file id. */
export function framedViewFiles(
  layouts: WorkspaceLayoutCache,
  tabLabels: LayoutContentFacts['tabLabels']
): Map<string, FramedViewFile> {
  const files = new Map<string, FramedViewFile>()
  for (const [key, layout] of Object.entries(layouts)) {
    for (const tab of layout.tabs) {
      if (tab.editorView) {
        const k = frameEditorFileKey(tab.editorView.file.worktreeId ?? key, tab.entityId)
        if (!files.has(k)) {
          files.set(k, {
            view: tab.editorView.view,
            file: {
              ...openFileOfLayoutEditorView(tab.editorView, { ...tab, worktreeId: key }),
              ...(tab.kind === 'pull-request'
                ? {
                    sourceControlOwnerHostId:
                      tab.sourceControlOwnerHostId ??
                      tab.editorView.file.sourceControlOwnerHostId ??
                      ((tab.editorView.file.worktreeId ?? key) === key
                        ? legacyPullRequestOwnerHost(tab.executionHostId)
                        : undefined)
                  }
                : {})
            }
          })
        }
      } else if (tab.kind === 'pull-request') {
        const entry = buildRestoredPullRequestFrameFile(
          tab.entityId,
          key,
          tabLabels[key]?.[tab.id],
          tab.sourceControlOwnerHostId ??
            (tab.entityId === `${key}::pull-request`
              ? legacyPullRequestOwnerHost(tab.executionHostId)
              : undefined)
        )
        const k = frameEditorFileKey(entry.owner, tab.entityId)
        if (!files.has(k)) {
          files.set(k, entry)
        }
      }
    }
  }
  return files
}

/** A file a frame's view shows: its saved record takes the view, else the view rebuilds it. */
export function withFramedViewFiles(
  openFiles: OpenFile[],
  framed: ReadonlyMap<string, FramedViewFile>
): OpenFile[] {
  if (framed.size === 0) {
    return openFiles
  }
  const placed = new Set<string>()
  const files = openFiles.map((file) => {
    const framedFile = framed.get(frameEditorFileKey(file.worktreeId, file.id))
    if (!framedFile) {
      return file
    }
    placed.add(frameEditorFileKey(file.worktreeId, file.id))
    // An edit tab on a conflicted file: the saved record is the file, the view its conflict.
    return { ...file, ...framedFile.view }
  })
  const rebuilt = [...framed].flatMap(([key, { file }]) => (placed.has(key) ? [] : [file]))
  return [...files, ...rebuilt]
}

/** The label the window's own open gives a frame's editor tab, from its view or its file record. */
function frameEditorTabLabel(tab: PublishedTab, layout: PublishedWorkspaceLayout): string | null {
  if (tab.editorView) {
    return editorTabLabelOf({
      mode: tab.editorView.view.mode,
      relativePath: tab.editorView.file.relativePath
    })
  }
  const file = layout.editorFiles.find((e) =>
    editorTabShowsFile(tab.entityId, e, layout.worktreeId)
  )
  if (file) {
    return file.relativePath
  }
  return tab.kind === 'pull-request' ? defaultPullRequestTabLabel() : null
}

/** An editor tab only a frame drew (the window never opened it) takes the label its open would. */
export function withEditorTabLabels(
  facts: LayoutContentFacts,
  layouts: WorkspaceLayoutCache
): LayoutContentFacts {
  const tabLabels = { ...facts.tabLabels }
  for (const [key, layout] of Object.entries(layouts)) {
    for (const tab of layout.tabs) {
      const label =
        isEditorTabContentType(tab.kind) && !tabLabels[key]?.[tab.id]
          ? frameEditorTabLabel(tab, layout)
          : null
      if (label) {
        tabLabels[key] = { ...tabLabels[key], [tab.id]: label }
      }
    }
  }
  return { ...facts, tabLabels }
}

export function withFrameEditorDrafts(
  view: DesktopLayoutView,
  layouts: WorkspaceLayoutCache
): DesktopLayoutView {
  const editorDrafts: DesktopLayoutView['editorDrafts'] = {}
  for (const [key, layout] of Object.entries(layouts)) {
    if (layout.editorDrafts) {
      editorDrafts[key] = { ...layout.editorDrafts }
    }
  }
  return { ...view, editorDrafts }
}
