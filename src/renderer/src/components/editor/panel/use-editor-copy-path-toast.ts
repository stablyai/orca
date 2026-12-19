import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { getEditorHeaderCopyState } from './header/editor-header'

/** Manages copying the active editor's path with a 1.5s confirmation toast and unmount-safe timer cleanup. */
export function useEditorCopyPathToast(activeFile: OpenFile | null): {
  panelRef: React.RefObject<HTMLDivElement | null>
  setPanelRef: (node: HTMLDivElement | null) => void
  copiedPathVisible: boolean
  handleCopyPath: () => Promise<void>
} {
  const panelRef = useRef<HTMLDivElement>(null)
  const [copiedPathToast, setCopiedPathToast] = useState<{ fileId: string; token: number } | null>(
    null
  )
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

  const handleCopyPath = useCallback(async (): Promise<void> => {
    if (!activeFile) {
      return
    }
    const copyState = getEditorHeaderCopyState(activeFile)
    if (!copyState.copyText) {
      return
    }
    try {
      const owner = getOpenFileRevealOwner(useAppStore.getState(), activeFile)
      await window.api.ui.writeClipboardText(formatClipboardFilePath(copyState.copyText, owner))
      if (!pathCopyMountedRef.current) {
        return
      }
      clearCopiedPathToastResetTimer()
      const nextToast = { fileId: activeFile.id, token: Date.now() }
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
      toast.error(
        translate('auto.components.skills.skillBackupRefusal.copyFailed', "Couldn't copy the path.")
      )
    }
  }, [activeFile, clearCopiedPathToastResetTimer])

  return {
    panelRef,
    setPanelRef,
    copiedPathVisible: copiedPathToast?.fileId === activeFile?.id,
    handleCopyPath
  }
}
