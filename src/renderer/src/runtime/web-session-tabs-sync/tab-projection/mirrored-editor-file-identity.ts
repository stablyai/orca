import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import {
  buildDiffEditorFileId,
  buildOwnedEditorFileId,
  runtimeOwnerKey
} from '../../../store/slices/editor/file-ids/editor-file-ids'
import type { ReadyEditorSurface } from '../state'

type EditorView = Pick<OpenFile, 'mode' | 'diffSource' | 'branchOldPath' | 'stagedInSubmodule'>

/** What a host's tab shows. Its row can't describe a branch or commit diff, so those show the file. */
export function mirroredEditorView(tab: ReadyEditorSurface): EditorView {
  if (tab.type === 'markdown') {
    return { mode: tab.mode }
  }
  return tab.mode === 'diff' && tab.diffSource
    ? {
        mode: 'diff',
        diffSource: tab.diffSource,
        branchOldPath: tab.oldPath,
        stagedInSubmodule: tab.stagedInSubmodule
      }
    : { mode: 'edit' }
}

type FileIndex = {
  byId: Map<string, OpenFile>
  byOwner: Map<string, OpenFile>
}
const indexes = new WeakMap<readonly OpenFile[], FileIndex>()

function ownerKey(
  filePath: string,
  worktreeId: string,
  environmentId: string | null | undefined,
  { mode, diffSource, stagedInSubmodule }: EditorView
): string {
  return JSON.stringify([
    worktreeId,
    runtimeOwnerKey(environmentId),
    mode ?? 'edit',
    // The same file can have both a staged parent range and a staged child index.
    mode === 'diff' ? diffSource : undefined,
    diffSource === 'staged' && stagedInSubmodule === true,
    filePath
  ])
}

function fileIndex(files: readonly OpenFile[]): FileIndex {
  const cached = indexes.get(files)
  if (cached) {
    return cached
  }
  const index: FileIndex = { byId: new Map(), byOwner: new Map() }
  for (const file of files) {
    if (!index.byId.has(file.id)) {
      index.byId.set(file.id, file)
    }
    const key = ownerKey(file.filePath, file.worktreeId, file.runtimeEnvironmentId, file)
    if (!index.byOwner.has(key)) {
      index.byOwner.set(key, file)
    }
  }
  indexes.set(files, index)
  return index
}

export function createMirroredEditorFileResolver(
  files: readonly OpenFile[],
  worktreeId: string,
  environmentId: string
) {
  const index = fileIndex(files)
  const retainedFiles = new Map<string, OpenFile>()
  const ownedFile = (filePath: string, view: EditorView) =>
    index.byOwner.get(ownerKey(filePath, worktreeId, environmentId, view))
  const editFileId = (filePath: string): string => {
    const existing = ownedFile(filePath, { mode: 'edit' })
    if (existing) {
      return existing.id
    }
    const previewSourceId = ownedFile(filePath, {
      mode: 'markdown-preview'
    })?.markdownPreviewSourceFileId
    if (previewSourceId) {
      return previewSourceId
    }
    // A server's file never takes its bare path, so no other owner's id can collide with it.
    return buildOwnedEditorFileId(filePath, worktreeId, environmentId)
  }
  return (tab: ReadyEditorSurface, existingTab: Tab | null) => {
    const view = mirroredEditorView(tab)
    const key = ownerKey(tab.filePath, worktreeId, environmentId, view)
    const retained = existingTab ? index.byId.get(existingTab.entityId) : undefined
    // Quiesce retained relay saves before changing ownership: live routes may hold drafts under the old ID.
    const preservesOwner =
      retained &&
      existingTab?.id === tab.id &&
      ownerKey(retained.filePath, retained.worktreeId, environmentId, retained) === key &&
      !retained.runtimeEnvironmentId?.trim()
    if (preservesOwner) {
      retainedFiles.set(key, retained)
    }
    const pendingFile = retainedFiles.get(key)
    if (pendingFile) {
      return {
        fileId: pendingFile.id,
        existingFile: pendingFile,
        sourceFileId: pendingFile.markdownPreviewSourceFileId,
        preservesOwner: true
      }
    }
    const sourceFileId =
      tab.type === 'markdown' && tab.mode === 'markdown-preview'
        ? editFileId(tab.sourceFilePath)
        : undefined
    const existingFile = ownedFile(tab.filePath, view)
    const fileId =
      existingFile?.id ??
      (view.diffSource
        ? buildDiffEditorFileId(
            worktreeId,
            view.diffSource,
            tab.relativePath,
            environmentId,
            view.stagedInSubmodule
          )
        : sourceFileId
          ? `markdown-preview::${sourceFileId}`
          : editFileId(tab.filePath))
    return {
      fileId,
      sourceFileId,
      preservesOwner: false,
      existingFile
    }
  }
}
