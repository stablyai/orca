import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { focusPaneIfFocusUnclaimed } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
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
import { isTerminalPanePasteTargetCurrent } from './terminal-paste-target-state'
import {
  pasteTextIntoTerminalPane,
  protectedPanePasteOptions
} from './terminal-pane-paste-dispatch'
import { useAppStore } from '@/store/index'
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
  ptyId: string | null,
  mayBeUnconnected?: boolean
): boolean => {
  return isTerminalPanePasteTargetCurrent({
    manager: context.managerRef.current,
    paneTransports: context.paneTransportsRef.current,
    paneId: pane.id,
    leafId: pane.leafId,
    transport,
    mayBeUnconnected,
    ptyId
  })
}

const executeTerminalPaneMenuPasteText = async (
  context: TerminalPaneMenuPasteContext,
  pane: ManagedPane,
  source: TerminalPasteSource,
  text: string,
  options?: TerminalPasteTextOptions
): Promise<boolean> => {
  const transport = context.paneTransportsRef.current.get(pane.id)
  const ptyId = transport?.getPtyId() ?? null
  const isTargetMounted = (mayBeUnconnected?: boolean): boolean =>
    isPanePasteTargetMounted(context, pane, transport, ptyId, mayBeUnconnected)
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
  const result = await pasteTerminalClipboard({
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
  })
  if (result.status !== 'pasted') {
    requestNativePasteForUnreadWindowsClipboard(result, pane)
    return
  }
  if (context.managerRef.current?.getActivePane()?.terminal === pane.terminal) {
    focusPaneIfFocusUnclaimed(pane)
  }
}
