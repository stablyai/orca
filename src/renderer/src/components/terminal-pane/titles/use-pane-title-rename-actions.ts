import { useCallback, useEffect, useEffectEvent } from 'react'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function usePaneTitleRenameActions({
  titles,
  rename,
  titleActions,
  tabSurface
}: Pick<TerminalPaneGroups, 'titles' | 'rename' | 'titleActions' | 'tabSurface'>) {
  const { paneTitlesRef } = titles
  const {
    renamingPaneId,
    renameSubmittedRef,
    renamePrefillRef,
    renameValue,
    closeRenameSession,
    setRenamingPaneId,
    renameBlurCommitEnabledRef,
    renameUserRequestedBlurCommitRef,
    renameRefocusFrameRef,
    renameSessionIdRef,
    renameInputRef,
    renameFocusFrameRef,
    renameEnableBlurFrameRef,
    cancelPendingRenameFrames
  } = rename
  const { removePaneTitle, changePaneTitle } = titleActions
  const handleRenameSubmit = useCallback(() => {
    if (renamingPaneId === null || renameSubmittedRef.current) {
      return
    }
    renameSubmittedRef.current = true
    const trimmed = renameValue.trim()
    if (trimmed.length === 0 || trimmed === renamePrefillRef.current.trim()) {
      if (paneTitlesRef.current[renamingPaneId]) {
        removePaneTitle(renamingPaneId)
      }
      closeRenameSession()
      setRenamingPaneId(null)
      return
    }
    closeRenameSession()
    setRenamingPaneId(null)
    changePaneTitle(renamingPaneId, trimmed)
  }, [
    closeRenameSession,
    renamingPaneId,
    renameValue,
    renamePrefillRef,
    removePaneTitle,
    changePaneTitle,
    paneTitlesRef,
    renameSubmittedRef,
    setRenamingPaneId
  ])
  // A jump to another tab or workspace removes the field without a click elsewhere.
  const { isRendererVisible } = tabSurface
  const submitRenameOnHide = useEffectEvent(handleRenameSubmit)
  useEffect(() => {
    if (!isRendererVisible) {
      submitRenameOnHide()
    }
  }, [isRendererVisible])
  const handleRenameCancel = useCallback(() => {
    renameSubmittedRef.current = true
    closeRenameSession()
    setRenamingPaneId(null)
  }, [closeRenameSession, renameSubmittedRef, setRenamingPaneId])
  const handleRenameBlur = useCallback(() => {
    if (renameSubmittedRef.current) {
      return
    }
    if (renameBlurCommitEnabledRef.current && renameUserRequestedBlurCommitRef.current) {
      handleRenameSubmit()
      return
    }
    if (renamingPaneId === null || renameRefocusFrameRef.current !== null) {
      return
    }
    const sessionId = renameSessionIdRef.current
    const paneId = renamingPaneId
    renameRefocusFrameRef.current = requestAnimationFrame(() => {
      renameRefocusFrameRef.current = null
      if (renameSessionIdRef.current !== sessionId || renamingPaneId !== paneId) {
        return
      }
      const input = renameInputRef.current
      if (!input) {
        renameBlurCommitEnabledRef.current = true
        return
      }
      input.focus()
      input.select()
      renameBlurCommitEnabledRef.current = true
    })
  }, [
    handleRenameSubmit,
    renamingPaneId,
    renameBlurCommitEnabledRef,
    renameInputRef,
    renameRefocusFrameRef,
    renameSessionIdRef,
    renameSubmittedRef,
    renameUserRequestedBlurCommitRef
  ])
  const handleRemoveTitle = useCallback(
    (paneId: number) => removePaneTitle(paneId),
    [removePaneTitle]
  )

  useEffect(() => {
    if (renamingPaneId === null) {
      return
    }
    const sessionId = renameSessionIdRef.current
    const paneId = renamingPaneId
    renameSubmittedRef.current = false
    renameFocusFrameRef.current = requestAnimationFrame(() => {
      renameFocusFrameRef.current = null
      if (renameSessionIdRef.current !== sessionId || renamingPaneId !== paneId) {
        return
      }
      const input = renameInputRef.current
      if (!input) {
        return
      }
      input.focus()
      input.select()
      renameEnableBlurFrameRef.current = requestAnimationFrame(() => {
        renameEnableBlurFrameRef.current = null
        if (
          renameSessionIdRef.current === sessionId &&
          renamingPaneId === paneId &&
          renameInputRef.current === input &&
          document.activeElement === input
        ) {
          renameBlurCommitEnabledRef.current = true
        }
      })
    })
    return () => cancelPendingRenameFrames()
  }, [
    cancelPendingRenameFrames,
    renamingPaneId,
    renameBlurCommitEnabledRef,
    renameEnableBlurFrameRef,
    renameFocusFrameRef,
    renameInputRef,
    renameSessionIdRef,
    renameSubmittedRef
  ])
  return { handleRenameSubmit, handleRenameCancel, handleRenameBlur, handleRemoveTitle }
}
