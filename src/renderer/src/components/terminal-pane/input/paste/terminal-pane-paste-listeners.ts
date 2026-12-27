import { recordRecentTerminalImage } from '../recent-terminal-images'
import { useAppStore } from '../../../../store/index'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { resolveTerminalPasteRuntimeEnvironmentId } from './terminal-paste-runtime'

import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import {
  firesNativePasteEvent,
  getClipboardEventText,
  shouldSuppressNativePaste
} from '../../clipboard/terminal-clipboard-event-paste'
import { isClipboardEventPasteRequired } from '@/lib/keyboard/terminal-paste-shortcuts'
import { assertClipboardTextWithinLimitWithYield } from '../../../../../../shared/clipboard/clipboard-text'
import { pasteTerminalClipboard } from '../../clipboard/terminal-clipboard-paste'
import {
  clipboardEventCarriesFiles,
  consumeUnreadWindowsClipboardNativePaste,
  requestNativePasteForUnreadWindowsClipboard
} from './terminal-unread-clipboard-native-paste'
import { clipboardEventCopiedFilePaths } from '@/components/native-chat/paste/native-chat-clipboard-payload'
import { clipboardEventImageFile } from '../../../../../../shared/native-chat/input/composer/native-chat-clipboard-event'
import { APP_MENU_PASTE_EVENT } from '@/lib/clipboard/menu/app-menu-paste'
import { registerSequenceActionRunner } from '@/lib/keyboard/keybinding-sequence-state'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import {
  APP_MENU_SELECTION_ACTION_EVENT,
  type AppMenuSelectionAction
} from '@/lib/app-commands/app-menu-selection-actions'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { copyTerminalSelection } from '../../clipboard/terminal-selection-copy'
import { isInsideNativeChatCover } from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'
import {
  resolveTerminalKeyboardPane,
  synchronizeTerminalKeyboardPane
} from '../keyboard/terminal-keyboard-pane-resolution'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'
import type { TerminalPanePasteExecution } from './terminal-pane-paste-execution'
import { formatClipboardImagePasteError } from './terminal-paste-errors'

export function registerTerminalPanePasteListeners({
  tabSurface,
  paneHost,
  errors,
  config,
  container,
  execution,
  isMac,
  shortcutPlatform
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'errors' | 'config'> & {
  container: HTMLDivElement
  execution: TerminalPanePasteExecution
  isMac: boolean
  shortcutPlatform: NodeJS.Platform
}): () => void {
  const { worktreeId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { setTerminalError } = errors
  const { keybindings } = config
  const {
    createPaneClipboardCopiedFiles,
    executePanePasteText,
    pasteFromClipboard,
    resolvePaneProtectedMultilinePasteOptions
  } = execution
  let suppressNextNativePaste = false
  let pasteSuppressionTimerId: number | null = null
  const onKeyPaste = (event: KeyboardEvent): void => {
    const target = event.target
    if (
      (target instanceof Element && target.closest('[data-terminal-search-root]')) ||
      isInsideNativeChatCover(target)
    ) {
      return
    }
    const matchesPaste = keybindingMatchesAction(
      'terminal.paste',
      event,
      shortcutPlatform,
      keybindings,
      { context: 'terminal' }
    )
    if (!matchesPaste) {
      if (shouldSuppressNativePaste(event, shortcutPlatform)) {
        suppressNextNativePaste = true
        if (pasteSuppressionTimerId !== null) {
          window.clearTimeout(pasteSuppressionTimerId)
        }
        pasteSuppressionTimerId = window.setTimeout(() => {
          pasteSuppressionTimerId = null
          suppressNextNativePaste = false
        }, 0)
      }
      return
    }
    if (isClipboardEventPasteRequired() && firesNativePasteEvent(event, isMac)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const manager = managerRef.current
    if (!manager) {
      return
    }
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (!pane) {
      return
    }
    suppressNextNativePaste = true
    if (pasteSuppressionTimerId !== null) {
      window.clearTimeout(pasteSuppressionTimerId)
    }
    pasteSuppressionTimerId = window.setTimeout(() => {
      pasteSuppressionTimerId = null
      suppressNextNativePaste = false
    }, 0)
    pasteFromClipboard(pane, 'keyboard')
  }

  const onPaste = (event: ClipboardEvent): void => {
    const target = event.target
    if (
      (target instanceof Element && target.closest('[data-terminal-search-root]')) ||
      isInsideNativeChatCover(target)
    ) {
      return
    }
    if (suppressNextNativePaste) {
      suppressNextNativePaste = false
      if (pasteSuppressionTimerId !== null) {
        window.clearTimeout(pasteSuppressionTimerId)
        pasteSuppressionTimerId = null
      }
      event.preventDefault()
      event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const manager = managerRef.current
    if (!manager) {
      return
    }
    const pane = resolveTerminalKeyboardPane(manager, target)
    if (!pane) {
      return
    }
    const isUnreadWindowsClipboardFallback = consumeUnreadWindowsClipboardNativePaste(pane)
    // Reading clipboardData.files encodes bitmaps synchronously in Chromium; only read it on the armed Windows fallback.
    const eventCopiedFilePaths = isUnreadWindowsClipboardFallback
      ? clipboardEventCopiedFilePaths(event)
      : []
    const eventCarriedFiles = clipboardEventCarriesFiles(event)
    if (isClipboardEventPasteRequired()) {
      const eventText = getClipboardEventText(event)
      pasteFromClipboard(pane, 'paste-event', {
        // Web-only: browsers expose copied files only to the paste event itself.
        readClipboardContent: async (options) => ({
          text: await assertClipboardTextWithinLimitWithYield(eventText, options),
          filePaths: [],
          linkHtml: '',
          hasImage: null
        }),
        eventImage: eventText ? null : clipboardEventImageFile(event),
        eventCopiedFilePaths,
        eventCarriedFiles,
        isUnreadWindowsClipboardFallback
      })
      return
    }
    pasteFromClipboard(pane, 'paste-event', {
      eventCopiedFilePaths,
      eventCarriedFiles,
      isUnreadWindowsClipboardFallback
    })
  }

  const onAppMenuPaste = (event: Event): void => {
    if (event.defaultPrevented) {
      return
    }
    const activeElementAtDispatch = document.activeElement
    if (
      !(activeElementAtDispatch instanceof Element) ||
      !container.contains(activeElementAtDispatch) ||
      activeElementAtDispatch.closest('[data-terminal-search-root]') ||
      isInsideNativeChatCover(activeElementAtDispatch)
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const manager = managerRef.current
    if (!manager) {
      return
    }
    // Menu pastes skip keydown's active-pane repair, so focus moved without a pointerdown (e.g. file drop) would target a stale pane.
    const pane = synchronizeTerminalKeyboardPane(manager, activeElementAtDispatch)
    if (!pane) {
      return
    }
    const connectionId = getConnectionId(worktreeId) ?? null
    const runtimeEnvironmentId = resolveTerminalPasteRuntimeEnvironmentId(
      useAppStore.getState(),
      worktreeId,
      paneTransportsRef.current.get(pane.id)
    )
    void pasteTerminalClipboard({
      readClipboardContent: window.api.ui.readClipboardPasteContent,
      saveClipboardImageAsTempFile: window.api.ui.saveClipboardImageAsTempFile,
      copiedFiles: createPaneClipboardCopiedFiles(pane),
      connectionId,
      runtimeEnvironmentId,
      onLocalImagePasted: (path) => recordRecentTerminalImage(pane.terminal, path, true),
      protectedMultilineTextPasteOptions: resolvePaneProtectedMultilinePasteOptions(pane),
      pasteText: (text, options) =>
        executePanePasteText(pane, 'app-menu', activeElementAtDispatch, text, options),
      onTextPasteError: () =>
        setTerminalError('Paste failed: clipboard text is too large for a safe terminal paste.'),
      onImagePasteError: (error) => setTerminalError(formatClipboardImagePasteError(error))
    })
      .then((result) => requestNativePasteForUnreadWindowsClipboard(result, pane))
      .catch(() => setTerminalError('Paste failed.'))
  }

  const onAppMenuSelectionAction = (event: Event): void => {
    const activeElement = document.activeElement
    if (
      !(activeElement instanceof Element) ||
      !container.contains(activeElement) ||
      isEditableTarget(activeElement) ||
      activeElement.closest('[data-terminal-search-root]') ||
      isInsideNativeChatCover(activeElement)
    ) {
      return
    }
    const manager = managerRef.current
    const pane = manager?.getActivePane() ?? manager?.getPanes()[0]
    if (!pane) {
      return
    }
    const action = (event as CustomEvent<AppMenuSelectionAction>).detail
    if (action === 'copy') {
      if (!pane.terminal.getSelection()) {
        return
      }
      event.preventDefault()
      void copyTerminalSelection({
        terminal: pane.terminal,
        writeClipboardText: window.api.ui.writeTerminalClipboardText
      }).catch(() => undefined)
      return
    }
    if (action === 'select-all') {
      event.preventDefault()
      pane.terminal.selectAll()
    }
  }

  const unregisterSequence = registerSequenceActionRunner(`terminal-paste:${tabSurface.tabId}`, {
    canRun: (actionId, { target }) =>
      actionId === 'terminal.paste' &&
      target instanceof HTMLElement &&
      target.classList.contains('xterm-helper-textarea') &&
      container.contains(target) &&
      !isInsideNativeChatCover(target) &&
      !isClipboardEventPasteRequired() &&
      !isModalBackdropShown(),
    run: (_, { target }) => {
      const manager = managerRef.current
      const pane = manager && synchronizeTerminalKeyboardPane(manager, target)
      if (!pane) {
        return false
      }
      pasteFromClipboard(pane, 'keyboard')
      return true
    }
  })
  container.addEventListener('keydown', onKeyPaste, { capture: true })
  container.addEventListener('paste', onPaste, { capture: true })
  window.addEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
  window.addEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAppMenuSelectionAction)
  return () => {
    unregisterSequence()
    if (pasteSuppressionTimerId !== null) {
      window.clearTimeout(pasteSuppressionTimerId)
    }
    container.removeEventListener('keydown', onKeyPaste, { capture: true })
    container.removeEventListener('paste', onPaste, { capture: true })
    window.removeEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
    window.removeEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAppMenuSelectionAction)
  }
}
