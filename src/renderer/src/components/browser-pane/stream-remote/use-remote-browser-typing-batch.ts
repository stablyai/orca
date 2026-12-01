import { useEffect, useLayoutEffect, useRef } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type {
  LatestRemoteBrowserInput,
  RemoteBrowserInputQueue
} from './remote-browser-input-queue'
import {
  isRemoteBrowserInputOpenedDialogError,
  isRemoteBrowserPageMissingError
} from './remote-browser-stream-errors'
import type { RemoteBrowserOperationToken } from './remote-browser-stream-tokens'
import type {
  RemoteBrowserPaneNotice,
  RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'
import type { BrowserPageEditCommand } from '../assemble-chrome/context-menu/browser-page-context-menu-items'
import type {
  RemoteBrowserClipboardChord,
  RemoteBrowserClipboardCommand
} from './remote-browser-clipboard-command'

export type CopyWrite = { text: string }

export type RemoteKeyboardInput =
  | { method: 'browser.keypress'; key: string }
  | { method: 'typedText'; text: string }
  | {
      method: 'browser.keyboardInsertText'
      text: string | null
      copyWriteAtPaste: CopyWrite | null
    }
  | {
      method: 'clipboardCommand'
      command: RemoteBrowserClipboardCommand
      chord: RemoteBrowserClipboardChord | null
      fallbackKey: string
    }
  | { method: 'execCommand'; command: 'undo' | 'redo' | 'selectAll' }

export function toRemoteEditKeyboardInput(
  command: BrowserPageEditCommand,
  lastCopyWrite: CopyWrite | null
): RemoteKeyboardInput {
  if (command === 'copy' || command === 'cut') {
    const key = command === 'copy' ? 'c' : 'x'
    return {
      method: 'clipboardCommand',
      command,
      chord: null,
      fallbackKey: `${getShortcutPlatform() === 'darwin' ? 'Meta' : 'Control'}+${key}`
    }
  }
  if (command === 'paste' || command === 'pasteAndMatchStyle') {
    return { method: 'browser.keyboardInsertText', text: null, copyWriteAtPaste: lastCopyWrite }
  }
  return { method: 'execCommand', command }
}

export type PendingRemoteTypingBatch = {
  target: RemoteBrowserRuntimeTarget
  pageId: string
  operationToken: RemoteBrowserOperationToken
  text: string
}

export function isCoalescablePrintableKey(key: string): boolean {
  return key.length === 1 && key !== ' ' && key !== '\n' && key !== '\r' && key !== '\t'
}

/** Coalesces consecutive plain printable keys queued while an earlier input RPC is in flight into one `browser.type` call. */
export function useRemoteBrowserTypingBatch(args: {
  inputQueue?: RemoteBrowserInputQueue
  runtimeWorktree: string
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  closeMissingRemotePage: (remotePageId?: string | null) => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
  closeSelectPopupForPageInput: () => void
}): React.RefObject<LatestRemoteBrowserInput<PendingRemoteTypingBatch> | null> {
  const {
    inputQueue,
    runtimeWorktree,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    setPaneNotice,
    closeSelectPopupForPageInput
  } = args
  const sendBatch = async (batch: PendingRemoteTypingBatch): Promise<void> => {
    const { target, pageId, operationToken, text } = batch
    if (!isCurrentRemoteOperationToken(operationToken) || text.length === 0) {
      return
    }
    const params = { worktree: runtimeWorktree, page: pageId }
    const rpcOptions = { timeoutMs: 15_000, suppressFeatureInteraction: true }
    closeSelectPopupForPageInput()
    try {
      await (text.length === 1
        ? callRuntimeRpc(target, 'browser.keypress', { ...params, key: text }, rpcOptions)
        : callRuntimeRpc(target, 'browser.type', { ...params, text }, rpcOptions))
    } catch (error) {
      if (isCurrentRemoteOperationToken(operationToken)) {
        if (isRemoteBrowserPageMissingError(error)) {
          closeMissingRemotePage(pageId)
          return
        }
        if (isRemoteBrowserInputOpenedDialogError(error)) {
          return
        }
        setPaneNotice({
          kind: 'consequence',
          text: error instanceof Error ? error.message : 'Remote keyboard input failed.'
        })
      }
    }
  }
  const sendBatchRef = useRef(sendBatch)
  useLayoutEffect(() => {
    sendBatchRef.current = sendBatch
  })
  const typingBatchRef = useRef<LatestRemoteBrowserInput<PendingRemoteTypingBatch> | null>(null)
  useEffect(() => {
    if (!inputQueue) {
      return
    }
    const lane = inputQueue.latest<PendingRemoteTypingBatch>({
      merge: (pending, next) =>
        pending?.target.environmentId === next.target.environmentId &&
        pending.pageId === next.pageId &&
        pending.operationToken.generation === next.operationToken.generation
          ? { ...next, text: pending.text + next.text }
          : next,
      send: (batch) => sendBatchRef.current(batch)
    })
    typingBatchRef.current = lane
    return () => {
      lane.dispose()
      typingBatchRef.current = null
    }
  }, [inputQueue])
  return typingBatchRef
}
