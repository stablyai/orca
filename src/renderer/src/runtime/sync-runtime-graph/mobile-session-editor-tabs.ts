import type { AppState } from '@/store/types'
import type {
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { editorRowHost } from '../../../../shared/workspace-session/session-tab-file-host'
import { editorTabFileName } from '../../../../shared/workspace-layout/editor-tabs/editor-tab-file-name'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import type { MobileSessionWorktreeInputs } from './types'
import {
  getMobileMarkdownSourceFile,
  isFileActiveEditorSurface,
  isMobileFileDiffSource,
  isUnifiedTabActiveInActiveGroup
} from './mobile-session-surfaces'

export function buildMobileMarkdownTab(
  inputs: MobileSessionWorktreeInputs,
  file: AppState['openFiles'][number],
  unifiedTab?: Tab
): RuntimeMobileSessionMarkdownTab | null {
  const sourceFile = getMobileMarkdownSourceFile(file, inputs.openFilesById)
  if (!sourceFile) {
    return null
  }
  const draftVersion = inputs.editorDraftVersionByFileId.get(sourceFile.id)
  const title = editorTabFileName(file.relativePath, file.filePath) || 'Markdown'
  const unifiedTabId = unifiedTab?.id
  const tabReference =
    unifiedTabId && !sourceFile.isUntitled && !isVirtualEditorFile(file)
      ? {
          unifiedTabId,
          kind: 'editor' as const,
          filePath: formatClipboardFilePath(
            file.filePath,
            inputs.fileRevealOwnerByFileId.get(file.id) ?? 'unresolved'
          )
        }
      : undefined
  return {
    type: 'markdown',
    ...(tabReference ? { tabReference } : {}),
    id: unifiedTabId ?? file.id,
    title,
    filePath: file.filePath,
    relativePath: file.relativePath,
    language: 'markdown',
    mode: file.mode === 'markdown-preview' ? 'markdown-preview' : 'edit',
    isDirty: file.isDirty || sourceFile.isDirty,
    isActive: unifiedTabId
      ? isUnifiedTabActiveInActiveGroup(inputs, unifiedTabId)
      : isFileActiveEditorSurface(inputs, file),
    sourceFileId: sourceFile.id,
    sourceFilePath: sourceFile.filePath,
    sourceRelativePath: sourceFile.relativePath,
    ...(sourceFile.isUntitled ? { isUntitled: true as const } : {}),
    documentVersion: draftVersion ?? `file:${sourceFile.id}`,
    color: unifiedTab?.color ?? null,
    isPinned: unifiedTab?.isPinned === true,
    ...editorRowHost(file)
  }
}

export function buildMobileFileTab(
  inputs: MobileSessionWorktreeInputs,
  file: AppState['openFiles'][number],
  unifiedTab?: Tab
): RuntimeMobileSessionFileTab {
  const title = editorTabFileName(file.relativePath, file.filePath) || 'File'
  const diffSource = isMobileFileDiffSource(file.diffSource) ? file.diffSource : undefined
  const unifiedTabId = unifiedTab?.id
  const tabReference =
    unifiedTabId && !isVirtualEditorFile(file)
      ? {
          unifiedTabId,
          kind: 'editor' as const,
          filePath: formatClipboardFilePath(
            file.filePath,
            inputs.fileRevealOwnerByFileId.get(file.id) ?? 'unresolved'
          )
        }
      : undefined
  return {
    type: 'file',
    ...(tabReference ? { tabReference } : {}),
    id: unifiedTabId ?? file.id,
    title,
    filePath: file.filePath,
    relativePath: file.relativePath,
    language: file.language,
    mode: file.mode === 'diff' ? 'diff' : 'edit',
    ...(diffSource ? { diffSource } : {}),
    ...(diffSource === 'staged' && file.branchOldPath ? { oldPath: file.branchOldPath } : {}),
    isDirty: file.isDirty,
    color: unifiedTab?.color ?? null,
    isPinned: unifiedTab?.isPinned === true,
    isActive: unifiedTabId
      ? isUnifiedTabActiveInActiveGroup(inputs, unifiedTabId)
      : isFileActiveEditorSurface(inputs, file),
    ...editorRowHost(file)
  }
}
