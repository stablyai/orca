import { editorViewPlacement } from '@/store/slices/editor/tabs/editor-view-placement'
import { useEffect, type RefObject } from 'react'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { canOpenMarkdownPreview, isMarkdownPreviewShortcut } from './markdown-preview-controls'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

type UseMarkdownPreviewShortcutParams = {
  activeViewStateId?: string | null
  activeFile: OpenFile | null
  panelRef: RefObject<HTMLDivElement | null>
  openMarkdownPreview: (
    file: {
      filePath: string
      relativePath: string
      worktreeId: string
      runtimeEnvironmentId?: string | null
      language: string
    },
    options?: {
      sourceFileId?: string
      placementWorkspaceId?: string
      targetGroupId?: string
      focusEditor?: boolean
    }
  ) => void
}

export function useMarkdownPreviewShortcut({
  activeFile,
  activeViewStateId,
  panelRef,
  openMarkdownPreview
}: UseMarkdownPreviewShortcutParams): void {
  const keybindings = useAppStoreKey('keybindings')
  const activeFilePath = activeFile?.filePath ?? null
  const activeFileRelativePath = activeFile?.relativePath ?? null
  const activeFileWorktreeId = activeFile?.worktreeId ?? null
  const activeFileId = activeFile?.id ?? null
  const activeFileMode = activeFile?.mode ?? null
  const activeFileDiffSource = activeFile?.diffSource
  const activeFileRuntimeEnvironmentId = activeFile?.runtimeEnvironmentId

  useEffect(() => {
    if (!activeFilePath || !activeFileRelativePath || !activeFileWorktreeId || !activeFileMode) {
      return
    }
    const shortcutLanguage =
      activeFileMode === 'diff'
        ? detectLanguage(activeFileRelativePath)
        : detectLanguage(activeFilePath)
    const canShowMarkdownPreview = canOpenMarkdownPreview({
      language: shortcutLanguage,
      mode: activeFileMode,
      diffSource: activeFileDiffSource
    })
    if (!canShowMarkdownPreview) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        !isMarkdownPreviewShortcut(event, getShortcutPlatform(), keybindings)
      ) {
        return
      }
      const root = panelRef.current
      const target = event.target
      if (!root || !(target instanceof Node) || !root.contains(target)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      openMarkdownPreview(
        {
          filePath: activeFilePath,
          relativePath: activeFileRelativePath,
          worktreeId: activeFileWorktreeId,
          runtimeEnvironmentId: activeFileRuntimeEnvironmentId,
          language: shortcutLanguage
        },
        {
          sourceFileId: activeFileId ?? undefined,
          focusEditor: true,
          ...(activeFile
            ? editorViewPlacement(useAppStore.getState(), activeFile, activeViewStateId)
            : {})
        }
      )
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [
    activeFile,
    activeViewStateId,
    activeFileDiffSource,
    activeFileMode,
    activeFilePath,
    activeFileId,
    activeFileRelativePath,
    activeFileRuntimeEnvironmentId,
    activeFileWorktreeId,
    keybindings,
    openMarkdownPreview,
    panelRef
  ])
}
