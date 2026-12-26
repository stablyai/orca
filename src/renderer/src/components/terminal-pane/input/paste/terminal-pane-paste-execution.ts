import { recordRecentTerminalImage } from '../recent-terminal-images'
import { useAppStore } from '../../../../store/index'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import {
  flushPrimarySelectionCapture,
  isPrimarySelectionEnabled,
  PRIMARY_SELECTION_MAX_LENGTH,
  readPrimarySelectionForShortcut
} from '@/lib/clipboard/primary-selection/primary-selection'
import { readTerminalClipboardSelection } from '../../clipboard/terminal-clipboard-selection-text'
import { terminalSelectionExceedsPrimaryLimit } from '../selection/terminal-primary-selection-limit'
import type { TerminalPasteSource, TerminalPasteTextOptions } from './terminal-paste-model'
import {
  resolveTerminalPasteRuntime,
  resolveTerminalPasteRuntimeEnvironmentId
} from './terminal-paste-runtime'
import {
  isTerminalPanePasteFocusCurrent,
  isTerminalPanePasteTargetCurrent
} from './terminal-paste-target-state'
import {
  pasteTextIntoTerminalPane,
  protectedPanePasteOptions
} from './terminal-pane-paste-dispatch'
import {
  formatClipboardImagePasteError,
  formatTerminalPasteExecutionError
} from './terminal-paste-errors'
import { recordTerminalUserInputForLeaf } from '../terminal-input-activity'
import { pasteTerminalClipboard } from '../../clipboard/terminal-clipboard-paste'
import { createTerminalClipboardCopiedFiles } from '../../clipboard/terminal-clipboard-copied-files'
import type {
  ClipboardPasteContent,
  ReadClipboardPasteContentOptions
} from '../../../../../../shared/clipboard/clipboard-paste-content'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'
import {
  reportUnpastedClipboardEventFiles,
  requestNativePasteForUnreadWindowsClipboard
} from './terminal-unread-clipboard-native-paste'

export type TerminalPanePasteExecution = ReturnType<typeof createTerminalPanePasteExecution>

export function createTerminalPanePasteExecution(
  {
    tabSurface,
    paneHost,
    errors,
    config
  }: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'errors' | 'config'>,
  shortcutPlatform: NodeJS.Platform
) {
  const { cwd, tabId, worktreeId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { setTerminalError } = errors
  const { forceBracketedMultilineTextPaste } = config
  const isPanePasteTargetMounted = (
    pane: ManagedPane,
    transport: PtyTransport | undefined,
    ptyId: string | null
  ): boolean =>
    isTerminalPanePasteTargetCurrent({
      manager: managerRef.current,
      paneTransports: paneTransportsRef.current,
      paneId: pane.id,
      leafId: pane.leafId,
      transport,
      ptyId
    })

  const executePanePasteText = async (
    pane: ManagedPane,
    source: TerminalPasteSource,
    activeElementAtDispatch: Element | null,
    text: string,
    options?: TerminalPasteTextOptions,
    stillOwnsPaste?: () => boolean
  ): Promise<boolean> => {
    const transport = paneTransportsRef.current.get(pane.id)
    const ptyId = transport?.getPtyId() ?? null
    const keyboardOwnedPaste =
      source === 'keyboard' || source === 'paste-event' || source === 'app-menu'
    const execution = await pasteTextIntoTerminalPane({
      pane,
      text,
      source,
      ptyId,
      runtime: resolveTerminalPasteRuntime({
        platform: shortcutPlatform,
        ptyId,
        transport,
        isWindowsConpty: forceBracketedMultilineTextPaste
      }),
      transport,
      inputKind: 'driving',
      isTargetCurrent: () => {
        if (!isPanePasteTargetMounted(pane, transport, ptyId) || stillOwnsPaste?.() === false) {
          return false
        }
        return isTerminalPanePasteFocusCurrent({
          requireSameFocusedElement: keyboardOwnedPaste,
          activeElementAtDispatch,
          paneContainer: pane.container
        })
      },
      canContinue: () => isPanePasteTargetMounted(pane, transport, ptyId),
      planOptions: options
    })
    if (execution.status !== 'pasted') {
      setTerminalError(formatTerminalPasteExecutionError(execution.reason))
      return false
    }
    if (text) {
      recordTerminalUserInputForLeaf(tabId, pane.leafId)
    }
    return true
  }

  // Resolve per pane/PTY host: Windows Codex needs input-record newlines even beside other protocols.
  const resolvePaneProtectedMultilinePasteOptions = (
    pane: ManagedPane
  ): TerminalPasteTextOptions | undefined => {
    return protectedPanePasteOptions({
      platform: shortcutPlatform,
      isWindowsClient: forceBracketedMultilineTextPaste,
      worktreeId,
      tabId,
      leafId: pane.leafId,
      transport: paneTransportsRef.current.get(pane.id)
    })
  }

  const createPaneClipboardCopiedFiles = (pane: ManagedPane) =>
    createTerminalClipboardCopiedFiles({
      managerRef,
      paneTransportsRef,
      worktreeId,
      tabId,
      cwd,
      pane
    })

  const pasteSelection = async (pane: ManagedPane): Promise<void> => {
    const activeElement = document.activeElement
    const transport = paneTransportsRef.current.get(pane.id)
    const ptyId = transport?.getPtyId()
    const stillOwnsPaste = (): boolean =>
      isPrimarySelectionEnabled() &&
      tabSurface.isActiveRef.current &&
      tabSurface.isVisibleRef.current &&
      document.hasFocus() &&
      document.activeElement === activeElement &&
      managerRef.current?.getActivePane()?.terminal === pane.terminal
    if (
      !ptyId ||
      !pane.terminal.element?.contains(activeElement) ||
      !stillOwnsPaste() ||
      !isPanePasteTargetMounted(pane, transport, ptyId)
    ) {
      return
    }
    // Flush before xterm clears the selection on input. An invalid capture must not fall back.
    const hasSelection = pane.terminal.hasSelection()
    const captured = flushPrimarySelectionCapture(hasSelection ? pane.terminal : undefined)
    if (
      captured === undefined &&
      hasSelection &&
      terminalSelectionExceedsPrimaryLimit(pane.terminal)
    ) {
      return
    }
    const text =
      captured ??
      (hasSelection
        ? readTerminalClipboardSelection(pane.terminal)
        : await readPrimarySelectionForShortcut())
    if (!text || text.length > PRIMARY_SELECTION_MAX_LENGTH || !isPrimarySelectionEnabled()) {
      return
    }
    if (!isPanePasteTargetMounted(pane, transport, ptyId)) {
      setTerminalError(formatTerminalPasteExecutionError('stale-target'))
      return
    }
    await executePanePasteText(
      pane,
      'keyboard',
      activeElement,
      text,
      resolvePaneProtectedMultilinePasteOptions(pane),
      stillOwnsPaste
    )
  }

  const pasteFromClipboard = (
    pane: ManagedPane,
    source: Extract<TerminalPasteSource, 'keyboard' | 'paste-event'>,
    {
      readClipboardContent = window.api.ui.readClipboardPasteContent,
      eventImage,
      eventCopiedFilePaths,
      eventCarriedFiles = false,
      isUnreadWindowsClipboardFallback = false
    }: {
      readClipboardContent?: (
        options: ReadClipboardPasteContentOptions
      ) => Promise<ClipboardPasteContent>
      /** Web only: the picture in the paste event, for pages that can't read the clipboard. */
      eventImage?: Blob | null
      eventCopiedFilePaths?: string[]
      eventCarriedFiles?: boolean
      isUnreadWindowsClipboardFallback?: boolean
    } = {}
  ): void => {
    const connectionId = getConnectionId(worktreeId) ?? null
    const runtimeEnvironmentId = resolveTerminalPasteRuntimeEnvironmentId(
      useAppStore.getState(),
      worktreeId,
      paneTransportsRef.current.get(pane.id)
    )
    const activeElementAtDispatch = document.activeElement
    void pasteTerminalClipboard({
      readClipboardContent,
      saveClipboardImageAsTempFile: (args) =>
        window.api.ui.saveClipboardImageAsTempFile(eventImage ? { ...args, eventImage } : args),
      copiedFiles: createPaneClipboardCopiedFiles(pane),
      eventCopiedFilePaths,
      connectionId,
      runtimeEnvironmentId,
      onLocalImagePasted: (path) => recordRecentTerminalImage(pane.terminal, path, true),
      protectedMultilineTextPasteOptions: resolvePaneProtectedMultilinePasteOptions(pane),
      pasteText: (text, options) =>
        executePanePasteText(pane, source, activeElementAtDispatch, text, options),
      onTextPasteError: () =>
        setTerminalError(formatTerminalPasteExecutionError('payload-too-large')),
      onImagePasteError: (error) => setTerminalError(formatClipboardImagePasteError(error))
    })
      .then((result) => {
        // The paste event this may trigger must not fall back again.
        if (source === 'keyboard') {
          requestNativePasteForUnreadWindowsClipboard(result, pane)
        } else if (
          isUnreadWindowsClipboardFallback ||
          !eventCarriedFiles ||
          !requestNativePasteForUnreadWindowsClipboard(result, pane)
        ) {
          reportUnpastedClipboardEventFiles(result, eventCarriedFiles)
        }
      })
      .catch(() => {
        setTerminalError(formatTerminalPasteExecutionError(undefined))
      })
  }

  return {
    createPaneClipboardCopiedFiles,
    executePanePasteText,
    pasteFromClipboard,
    pasteSelection,
    resolvePaneProtectedMultilinePasteOptions
  }
}
