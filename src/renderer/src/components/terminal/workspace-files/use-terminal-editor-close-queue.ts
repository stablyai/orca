import { useCallback, useRef } from 'react'
import { useAppStore } from '../../../store/index'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import { runAfterEditorFramesFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { filesToAskAboutOnClose } from '@/store/slices/editor/closing/files-to-ask-about-on-close'
import { restoreViewBeforeClosePrompts } from './view-before-close-prompts'
import { appendUniqueOpenFileIds } from './unsaved-close-queue'
import { isPinnedActiveEditorTab } from '../workbench/terminal-workspace-model'
import {
  editorCloseTarget,
  editorTabNeedsSavePrompt
} from '@/store/slices/editor/tabs/editor-tab-close-target'
import {
  editorPlacementIndex,
  openFileIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import { editorViewTab } from '@/store/slices/editor/tabs/editor-view-placement'
import { selectWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import type { TerminalEditorCloseFoundation } from './use-terminal-editor-close-foundation'

export function useTerminalEditorCloseQueue(controller: TerminalEditorCloseFoundation) {
  const {
    activeWorktreeId,
    closeFile,
    closedReactionsRef,
    inFlightSaveFileIdRef,
    pendingEditorCloseQueueRef,
    proceedToNativeWindowClose,
    setActiveFile,
    setActiveTabType,
    setSaveDialogFileId,
    windowCloseAfterDirtyRef
  } = controller
  const closeTabIds = useRef(new Map<string, string>())
  const queuedEditorCloseTabId = useCallback(
    (fileId: string) => closeTabIds.current.get(fileId),
    []
  )
  const pinConfirmedTabIds = useRef(new Set<string>())
  const isQueuedPinConfirmed = useCallback(
    (tabId: string | undefined) => tabId !== undefined && pinConfirmedTabIds.current.has(tabId),
    []
  )
  /** A closing window only asks about its files; a queued tab was asked to close. */
  const isWindowClosePrompt = useCallback(
    (fileId: string) =>
      windowCloseAfterDirtyRef.current !== null &&
      !pendingEditorCloseQueueRef.current.includes(fileId),
    [pendingEditorCloseQueueRef, windowCloseAfterDirtyRef]
  )
  const waitForFileClosed = useCallback((fileId: string, timeoutMs: number, tabId?: string) => {
    let stopWaiting = (): void => {}
    const closed = new Promise<boolean>((resolve) => {
      const settle = (isClosed: boolean): void => {
        stopWaiting()
        resolve(isClosed)
      }
      const settleIfClosed = (state: ReturnType<typeof useAppStore.getState>): void => {
        const isOpen = tabId
          ? editorPlacementIndex(state.unifiedTabsByWorktree).workspaceByTabId.has(tabId)
          : openFileIndex(state.openFiles).has(fileId)
        if (!isOpen) {
          settle(true)
        }
      }
      const timeoutId = window.setTimeout(() => settle(false), timeoutMs)
      const unsubscribe = useAppStore.subscribe(settleIfClosed)
      stopWaiting = () => {
        window.clearTimeout(timeoutId)
        unsubscribe()
      }
      settleIfClosed(useAppStore.getState())
    })
    return { closed, stopWaiting }
  }, [])

  const settleQueuedClose = useCallback(
    (fileId: string) => {
      closeTabIds.current.delete(fileId)
      pendingEditorCloseQueueRef.current = pendingEditorCloseQueueRef.current.filter(
        (queuedId) => queuedId !== fileId
      )
      const onClosed = closedReactionsRef.current.get(fileId)
      closedReactionsRef.current.delete(fileId)
      onClosed?.()
    },
    [closedReactionsRef, pendingEditorCloseQueueRef]
  )

  const getNextQueuedEditorClose = useCallback((): string | null => {
    while (pendingEditorCloseQueueRef.current.length > 0) {
      const fileId = pendingEditorCloseQueueRef.current[0]
      if (inFlightSaveFileIdRef.current === fileId) {
        return null
      }
      const state = useAppStore.getState()
      if (!openFileIndex(state.openFiles).has(fileId)) {
        settleQueuedClose(fileId)
        continue
      }
      const tabId = closeTabIds.current.get(fileId)
      const tab = tabId ? editorCloseTarget(state, tabId).tab : undefined
      if (tabId && !tab) {
        settleQueuedClose(fileId)
        continue
      }
      if (tab ? !editorTabNeedsSavePrompt(state, tab) : !needsSavePromptOnClose(state, fileId)) {
        if (tab) {
          state.closeUnifiedTab(tab.id, { pinConfirmed: isQueuedPinConfirmed(tab.id) })
        } else {
          closeFile(fileId)
        }
        settleQueuedClose(fileId)
        continue
      }
      return fileId
    }
    return null
  }, [
    closeFile,
    inFlightSaveFileIdRef,
    isQueuedPinConfirmed,
    pendingEditorCloseQueueRef,
    settleQueuedClose
  ])

  const advanceEditorCloseQueue = useCallback(() => {
    const pendingWindowClose = windowCloseAfterDirtyRef.current
    let nextFileId = getNextQueuedEditorClose()
    if (!nextFileId && inFlightSaveFileIdRef.current) {
      return
    }
    if (!nextFileId && pendingWindowClose) {
      closeTabIds.current.clear()
      nextFileId = filesToAskAboutOnClose(useAppStore.getState())[0]?.id ?? null
    }
    if (nextFileId) {
      const state = useAppStore.getState()
      const file = openFileIndex(state.openFiles).get(nextFileId)
      const tabId = closeTabIds.current.get(nextFileId)
      const tab = tabId ? editorCloseTarget(state, tabId).tab : undefined
      const workspaceId = tab?.worktreeId ?? file?.worktreeId ?? state.activeWorktreeId
      if (workspaceId && pendingWindowClose?.stateBefore.has(workspaceId) === false) {
        pendingWindowClose.stateBefore.set(workspaceId, state)
      }
      if (workspaceId && workspaceId !== state.activeWorktreeId) {
        selectWorkspaceSurface(state, workspaceId)
      }
      if (tab) {
        state.activateTab(tab.id, { preservePreview: true })
      }
      setActiveFile(nextFileId, workspaceId ?? undefined)
      setActiveTabType('editor', workspaceId)
      setSaveDialogFileId(nextFileId)
      return
    }
    setSaveDialogFileId(null)
    if (pendingWindowClose) {
      windowCloseAfterDirtyRef.current = null
      restoreViewBeforeClosePrompts(useAppStore.getState(), pendingWindowClose.stateBefore)
      proceedToNativeWindowClose(pendingWindowClose.isQuitting)
    }
  }, [
    getNextQueuedEditorClose,
    inFlightSaveFileIdRef,
    proceedToNativeWindowClose,
    setActiveFile,
    setActiveTabType,
    setSaveDialogFileId,
    windowCloseAfterDirtyRef
  ])

  const queueEditorCloseRequests = useCallback(
    (fileIds: string[], pinConfirmed = false) => {
      const state = useAppStore.getState()
      if (pendingEditorCloseQueueRef.current.length === 0) {
        closeTabIds.current.clear()
      }
      const requests = fileIds.flatMap((id) => {
        const { file, tab } = editorCloseTarget(state, id)
        if (!file) {
          return []
        }
        if (tab) {
          closeTabIds.current.set(file.id, tab.id)
          pinConfirmedTabIds.current.delete(tab.id)
          if (pinConfirmed) {
            pinConfirmedTabIds.current.add(tab.id)
          }
        } else {
          closeTabIds.current.delete(file.id)
        }
        return [file.id]
      })
      pendingEditorCloseQueueRef.current = appendUniqueOpenFileIds(
        pendingEditorCloseQueueRef.current,
        requests,
        new Set(useAppStore.getState().openFiles.map((file) => file.id))
      )
      advanceEditorCloseQueue()
    },
    [advanceEditorCloseQueue, pendingEditorCloseQueueRef]
  )

  const handleCloseFile = useCallback(
    (id: string) => {
      const state = useAppStore.getState()
      const requested = editorCloseTarget(state, id)
      const file = requested.file
      if (!file) {
        return
      }
      const tab = requested.tab ?? editorViewTab(state, file.id)
      if (
        tab?.isPinned ||
        (activeWorktreeId && !tab && isPinnedActiveEditorTab(state, activeWorktreeId, file.id))
      ) {
        return
      }
      runAfterEditorFramesFlush(state, [file.id], () => {
        const latest = useAppStore.getState()
        const live = tab ? editorCloseTarget(latest, tab.id).tab : undefined
        if (tab && !live) {
          return
        }
        if (
          live ? editorTabNeedsSavePrompt(latest, live) : needsSavePromptOnClose(latest, file.id)
        ) {
          queueEditorCloseRequests([live?.id ?? file.id])
          return
        }
        if (live) {
          latest.closeUnifiedTab(live.id)
        } else {
          closeFile(file.id)
        }
      })
    },
    [activeWorktreeId, closeFile, queueEditorCloseRequests]
  )

  return {
    queuedEditorCloseTabId,
    isQueuedPinConfirmed,
    isWindowClosePrompt,
    waitForFileClosed,
    settleQueuedClose,
    getNextQueuedEditorClose,
    advanceEditorCloseQueue,
    queueEditorCloseRequests,
    handleCloseFile
  }
}

export type TerminalEditorCloseQueueController = TerminalEditorCloseFoundation &
  ReturnType<typeof useTerminalEditorCloseQueue>
