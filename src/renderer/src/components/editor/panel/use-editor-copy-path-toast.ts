import { useCallback, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { getEditorCopyPathText, type EditorCopyPathKind } from './use-editor-copy-path-shortcuts'

/** Manages copying the active editor's path or relative path with a 1.5s confirmation toast and unmount-safe timer cleanup. */
export function useEditorCopyPathToast(activeFile: OpenFile | null): {
  panelRef: React.RefObject<HTMLDivElement | null>
  setPanelRef: (node: HTMLDivElement | null) => void
  copiedPathVisible: boolean
  copiedPathKind: EditorCopyPathKind
  handleCopyPath: () => Promise<void>
  handleCopyRelativePath: () => Promise<void>
} {
  const panelRef = useRef<HTMLDivElement>(null)
  const [copiedPathToast, setCopiedPathToast] = useState<{
    fileId: string
    kind: EditorCopyPathKind
    token: number
  } | null>(null)
  const toastTokenRef = useRef(0)
  const copiedPathToastResetTimerRef = useRef<number | null>(null)
  const pathCopyMountedRef = useRef(false)

  const clearCopiedPathToastResetTimer = useCallback((): void => {
    if (copiedPathToastResetTimerRef.current !== null) {
      window.clearTimeout(copiedPathToastResetTimerRef.current)
      copiedPathToastResetTimerRef.current = null
    }
  }, [])

  const setPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node
      pathCopyMountedRef.current = node !== null
      if (!node) {
        clearCopiedPathToastResetTimer()
      }
    },
    [clearCopiedPathToastResetTimer]
  )

  const copyWithToast = useCallback(
    async (kind: EditorCopyPathKind): Promise<void> => {
      if (!activeFile) {
        return
      }
      const copyText = getEditorCopyPathText(activeFile, kind)
      if (!copyText) {
        return
      }
      try {
        const clipboardText =
          kind === 'path'
            ? formatClipboardFilePath(
                copyText,
                getOpenFileRevealOwner(useAppStore.getState(), activeFile)
              )
            : copyText
        await window.api.ui.writeClipboardText(clipboardText)
        if (!pathCopyMountedRef.current) {
          return
        }
        clearCopiedPathToastResetTimer()
        toastTokenRef.current += 1
        const nextToast = { fileId: activeFile.id, kind, token: toastTokenRef.current }
        setCopiedPathToast(nextToast)
        copiedPathToastResetTimerRef.current = window.setTimeout(() => {
          copiedPathToastResetTimerRef.current = null
          setCopiedPathToast((current) => (current?.token === nextToast.token ? null : current))
        }, 1500)
      } catch {
        if (!pathCopyMountedRef.current) {
          return
        }
        clearCopiedPathToastResetTimer()
        setCopiedPathToast(null)
      }
    },
    [activeFile, clearCopiedPathToastResetTimer]
  )

  const handleCopyPath = useCallback((): Promise<void> => copyWithToast('path'), [copyWithToast])
  const handleCopyRelativePath = useCallback(
    (): Promise<void> => copyWithToast('relativePath'),
    [copyWithToast]
  )

  const isActiveFileToast = copiedPathToast?.fileId === activeFile?.id

  return {
    panelRef,
    setPanelRef,
    copiedPathVisible: isActiveFileToast,
    copiedPathKind: isActiveFileToast && copiedPathToast ? copiedPathToast.kind : 'path',
    handleCopyPath,
    handleCopyRelativePath
  }
}
