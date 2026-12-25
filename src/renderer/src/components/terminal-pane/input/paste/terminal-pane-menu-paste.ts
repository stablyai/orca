import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { requestNativeChatCoverPaste } from './native-chat-cover-paste'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { pasteTerminalClipboard } from '../../clipboard/terminal-clipboard-paste'
import { createTerminalClipboardCopiedFiles } from '../../clipboard/terminal-clipboard-copied-files'
import type { TerminalPasteSource, TerminalPasteTextOptions } from './terminal-paste-model'
import {
  formatClipboardImagePasteError,
  formatTerminalPasteExecutionError
} from './terminal-paste-errors'
import {
  resolveTerminalPasteRuntime,
  resolveTerminalPasteRuntimeEnvironmentId
} from './terminal-paste-runtime'
import { isOtherPasteTarget, isTerminalPanePasteTargetCurrent } from './terminal-paste-target-state'
import {
  pasteTextIntoTerminalPane,
  protectedPanePasteOptions
} from './terminal-pane-paste-dispatch'
import { useAppStore } from '@/store/index'
import { pasteWaitsOutsideTheApp } from './terminal-typing-behind-paste'
import { recordTerminalUserInputForLeaf } from '../terminal-input-activity'
import { recordRecentTerminalImage } from '../recent-terminal-images'
import { requestNativePasteForUnreadWindowsClipboard } from './terminal-unread-clipboard-native-paste'

export type TerminalPaneMenuPasteContext = {
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  tabId: string
  worktreeId: string
  cwd?: string
  forceBracketedMultilineTextPaste: boolean
  onPasteError: (message: string) => void
}

const isPanePasteTargetMounted = (
  context: TerminalPaneMenuPasteContext,
  pane: ManagedPane,
  transport: PtyTransport | undefined,
  ptyId: string | null
): boolean => {
  return isTerminalPanePasteTargetCurrent({
    manager: context.managerRef.current,
    paneTransports: context.paneTransportsRef.current,
    paneId: pane.id,
    leafId: pane.leafId,
    transport,
    ptyId
  })
}

export const executeTerminalPaneMenuPasteText = async (
  context: TerminalPaneMenuPasteContext,
  pane: ManagedPane,
  source: TerminalPasteSource,
  text: string,
  options?: TerminalPasteTextOptions
): Promise<boolean> => {
  const transport = context.paneTransportsRef.current.get(pane.id)
  const ptyId = transport?.getPtyId() ?? null
  const isTargetMounted = (): boolean => isPanePasteTargetMounted(context, pane, transport, ptyId)
  const execution = await pasteTextIntoTerminalPane({
    pane,
    text,
    source,
    ptyId,
    runtime: resolveTerminalPasteRuntime({
      platform: getShortcutPlatform(),
      ptyId,
      transport,
      isWindowsConpty: context.forceBracketedMultilineTextPaste
    }),
    transport,
    inputKind: 'driving',
    isTargetCurrent: isTargetMounted,
    canContinue: isTargetMounted,
    planOptions: options
  })
  if (execution.status !== 'pasted') {
    context.onPasteError(formatTerminalPasteExecutionError(execution.reason))
    return false
  }
  if (text) {
    recordTerminalUserInputForLeaf(context.tabId, pane.leafId)
  }
  return true
}

const MENU_FOCUS_SETTLE_MS = 200

/** True once the user, no longer frozen out by a slow clipboard, has started typing somewhere else. */
const watchForMovingOn = (pane: ManagedPane): (() => boolean) => {
  let focusAfterMenu: Element | null | undefined
  const timer = setTimeout(() => {
    focusAfterMenu = document.activeElement
  }, MENU_FOCUS_SETTLE_MS)
  return () => {
    clearTimeout(timer)
    const { activeElement } = document
    return (
      pasteWaitsOutsideTheApp() &&
      focusAfterMenu !== undefined &&
      activeElement !== focusAfterMenu &&
      !pane.container.contains(activeElement) &&
      isOtherPasteTarget(activeElement)
    )
  }
}

export const pasteTerminalPaneMenuClipboard = async (
  context: TerminalPaneMenuPasteContext,
  pane: ManagedPane | null,
  source: Extract<TerminalPasteSource, 'context-menu' | 'right-click'>
): Promise<void> => {
  if (!pane) {
    return
  }
  if (requestNativeChatCoverPaste(pane)) {
    return
  }
  const { tabId, worktreeId, forceBracketedMultilineTextPaste, onPasteError } = context
  const connectionId = getConnectionId(worktreeId) ?? null
  const state = useAppStore.getState()
  const transport = context.paneTransportsRef.current.get(pane.id) ?? null
  const runtimeEnvironmentId = resolveTerminalPasteRuntimeEnvironmentId(
    state,
    worktreeId,
    transport
  )
  const hasMovedOn = watchForMovingOn(pane)
  const result = await pasteTerminalClipboard({
    terminal: pane.terminal,
    getPtyId: () => context.paneTransportsRef.current.get(pane.id)?.getPtyId() ?? null,
    readClipboardContent: window.api.ui.readClipboardPasteContent,
    saveClipboardImageAsTempFile: window.api.ui.saveClipboardImageAsTempFile,
    copiedFiles: createTerminalClipboardCopiedFiles({
      managerRef: context.managerRef,
      paneTransportsRef: context.paneTransportsRef,
      worktreeId,
      tabId,
      cwd: context.cwd,
      pane
    }),
    connectionId,
    runtimeEnvironmentId,
    onLocalImagePasted: (path) => recordRecentTerminalImage(pane.terminal, path, true),
    protectedMultilineTextPasteOptions: protectedPanePasteOptions({
      platform: getShortcutPlatform(),
      isWindowsClient: forceBracketedMultilineTextPaste,
      worktreeId,
      tabId,
      leafId: pane.leafId,
      transport: transport ?? undefined
    }),
    pasteText: (text, options) =>
      executeTerminalPaneMenuPasteText(context, pane, source, text, options),
    onTextPasteError: () => onPasteError(formatTerminalPasteExecutionError('payload-too-large')),
    onImagePasteError: (error) => onPasteError(formatClipboardImagePasteError(error))
  }).catch(() => null)
  if (!result) {
    onPasteError(formatTerminalPasteExecutionError(undefined))
    return
  }
  if (result.status !== 'pasted') {
    requestNativePasteForUnreadWindowsClipboard(result, pane)
    return
  }
  // Refocus after completed paste only; a rejected async target must not steal focus from a newer control.
  if (!hasMovedOn()) {
    pane.terminal.focus()
  }
}
