import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { useAppStore } from '@/store/index'
import type { PendingEditorFocusRequest } from '@/store/slices/editor/types/pending-editor-reveal'
import { getExplorerTreeView } from '@/store/slices/right-sidebar/right-sidebar-route'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import {
  nativeChatPromptClaimsShortcut,
  textInputOwnsComposition
} from '../../../../../../shared/keybindings/text-input-shortcut-policy'

type ExplorerFileOpen = {
  request: PendingEditorFocusRequest
  filePath: string
  host: ExecutionHostId
  runtimeEnvironmentId: string | null
}

function getEditorKeyboardPane(target: EventTarget | null): HTMLElement | null {
  if (
    target instanceof Element &&
    target.matches(
      '.rich-markdown-editor.ProseMirror, .monaco-editor :is(textarea.inputarea, .native-edit-context), [data-editor-document-focus]'
    )
  ) {
    return target.closest<HTMLElement>('[data-tab-group-body-id]')
  }
  return null
}

function isExplorerFileListActive(state: AppState, worktreeId: string): boolean {
  return (
    state.activeWorktreeId === worktreeId &&
    state.rightSidebarOpen &&
    state.rightSidebarTab === 'explorer' &&
    getExplorerTreeView(state) === 'files'
  )
}

export function useFileExplorerEditorCopyPath(opts: {
  containerRef: RefObject<HTMLDivElement | null>
  pathOwner: LocalPathOpenOwner
}): void {
  const openedFromExplorer = useRef<ExplorerFileOpen | null>(null)
  const rememberExplorerOpen = useEffectEvent(
    (state: AppState, request: PendingEditorFocusRequest) => {
      openedFromExplorer.current = null
      const origin = request.focusedAtOpen?.deref()
      const filePath = origin?.getAttribute('data-file-explorer-path')
      if (
        !isExplorerFileListActive(state, request.worktreeId) ||
        !origin ||
        !filePath ||
        !opts.containerRef.current?.contains(origin)
      ) {
        return
      }
      const file = state.openFiles.find((entry) => entry.id === request.fileId)
      if (file?.filePath === filePath && file.worktreeId === request.worktreeId) {
        openedFromExplorer.current = {
          request,
          filePath,
          host: getOpenFileExecutionHostId(file),
          runtimeEnvironmentId: file.runtimeEnvironmentId ?? null
        }
      }
    }
  )

  const tryCopyPath = useEffectEvent((event: KeyboardEvent) => {
    if (
      !openedFromExplorer.current ||
      event.defaultPrevented ||
      (!event.altKey && !event.ctrlKey && !event.metaKey) ||
      isImeOwnedKeyboardEvent(event) ||
      textInputOwnsComposition(event)
    ) {
      return
    }
    const { request, filePath, host, runtimeEnvironmentId } = openedFromExplorer.current
    const state = useAppStore.getState()
    if (
      !keybindingMatchesAction('fileExplorer.copyPath', event, 'win32', state.keybindings) ||
      (event.ctrlKey && !event.altKey && nativeChatPromptClaimsShortcut(event, 'win32')) ||
      !isExplorerFileListActive(state, request.worktreeId)
    ) {
      return
    }
    const pane = getEditorKeyboardPane(event.target)
    const tab = state.getActiveTab(request.worktreeId)
    if (
      !pane ||
      event.target !== document.activeElement ||
      pane.dataset.worktreeId !== request.worktreeId ||
      tab?.id !== request.viewStateId ||
      tab.entityId !== request.fileId ||
      tab.groupId !== pane.dataset.tabGroupBodyId ||
      hasVisibleOverlay({ ignoreDismissed: true })
    ) {
      return
    }
    const file = state.openFiles.find((entry) => entry.id === request.fileId)
    if (
      !file ||
      file.mode !== 'edit' ||
      state.editorViewMode[file.id] === 'changes' ||
      file.worktreeId !== request.worktreeId ||
      file.filePath !== filePath ||
      host !== getOpenFileExecutionHostId(file) ||
      (file.runtimeEnvironmentId ?? null) !== runtimeEnvironmentId
    ) {
      return
    }

    event.preventDefault()
    if (!event.repeat) {
      void window.api.ui.writeClipboardText(formatClipboardFilePath(filePath, opts.pathOwner))
    }
  })

  useEffect(() => {
    if (getShortcutPlatform() !== 'win32' || isWebClientLocation()) {
      return
    }
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      const request = state.pendingEditorFocusRequest
      if (request && request !== previous.pendingEditorFocusRequest) {
        rememberExplorerOpen(state, request)
        return
      }
      const opened = openedFromExplorer.current?.request
      if (!opened) {
        return
      }
      const { worktreeId, viewStateId } = opened
      const tabSelectionChanged =
        state.activeGroupIdByWorktree[worktreeId] !==
          previous.activeGroupIdByWorktree[worktreeId] ||
        state.groupsByWorktree[worktreeId] !== previous.groupsByWorktree[worktreeId] ||
        state.unifiedTabsByWorktree[worktreeId] !== previous.unifiedTabsByWorktree[worktreeId]
      if (
        !isExplorerFileListActive(state, worktreeId) ||
        (state.activeWorkspaceExecutionHostId ?? 'local') !==
          (previous.activeWorkspaceExecutionHostId ?? 'local') ||
        (tabSelectionChanged && state.getActiveTab(worktreeId)?.id !== viewStateId)
      ) {
        openedFromExplorer.current = null
      }
    })
    const keydown = (event: KeyboardEvent): void => tryCopyPath(event)
    const focusout = (event: FocusEvent): void => {
      if (!openedFromExplorer.current) {
        return
      }
      const pane = getEditorKeyboardPane(event.target)
      if (pane && pane !== getEditorKeyboardPane(event.relatedTarget)) {
        openedFromExplorer.current = null
      }
    }
    window.addEventListener('keydown', keydown)
    window.addEventListener('focusout', focusout)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('focusout', focusout)
      unsubscribe()
    }
  }, [])
}
