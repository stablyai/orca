import { useEffect, useLayoutEffect, useRef } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { observedRuntimeEnvironmentRuntimeId } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type {
  LatestRemoteBrowserInput,
  RemoteBrowserInputQueue
} from './remote-browser-input-queue'
import {
  isRemoteBrowserInputOpenedDialogError,
  isRemoteBrowserPageMissingError
} from './stream/remote-browser-stream-errors'
import type { RemoteBrowserOperationToken } from './stream/remote-browser-stream-tokens'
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
      onCopyFallback?: () => void | Promise<string | null>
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

// Older hosts block `browser.type` when team Browser Use is off; remember per host session and fall back to keypress.
const browserTypeBlockedByHost = new Set<string>()

function hostSessionKey(environmentId: string): string {
  return `${environmentId}:${observedRuntimeEnvironmentRuntimeId(environmentId) ?? ''}`
}

function isBrowserUseDisabledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  if ('code' in error && error.code === 'browser_use_disabled') {
    return true
  }
  return (
    error instanceof Error && /browser_use_disabled|browser use is turned off/i.test(error.message)
  )
}

export type RemoteTypingBatchRpcSender = (
  target: RemoteBrowserRuntimeTarget,
  method: string,
  params?: Record<string, unknown>,
  options?: { timeoutMs?: number; suppressFeatureInteraction?: boolean }
) => Promise<unknown>

export async function dispatchRemoteTypingBatch(args: {
  batch: PendingRemoteTypingBatch
  runtimeWorktree: string
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  sendRpc?: RemoteTypingBatchRpcSender
}): Promise<void> {
  const { batch, runtimeWorktree, isCurrentRemoteOperationToken, sendRpc = callRuntimeRpc } = args
  const { target, pageId, operationToken, text } = batch
  if (!isCurrentRemoteOperationToken(operationToken) || text.length === 0) {
    return
  }
  const params = { worktree: runtimeWorktree, page: pageId }
  const rpcOptions = { timeoutMs: 15_000, suppressFeatureInteraction: true }
  const sendPerCharKeypress = async (): Promise<void> => {
    for (const char of text) {
      if (!isCurrentRemoteOperationToken(operationToken)) {
        return
      }
      await sendRpc(target, 'browser.keypress', { ...params, key: char }, rpcOptions)
    }
  }
  if (text.length === 1) {
    await sendRpc(target, 'browser.keypress', { ...params, key: text }, rpcOptions)
    return
  }
  const hostKey = hostSessionKey(target.environmentId)
  if (browserTypeBlockedByHost.has(hostKey)) {
    await sendPerCharKeypress()
    return
  }
  try {
    await sendRpc(target, 'browser.type', { ...params, input: text }, rpcOptions)
  } catch (error) {
    if (!isBrowserUseDisabledError(error)) {
      throw error
    }
    browserTypeBlockedByHost.add(hostKey)
    await sendPerCharKeypress()
  }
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
    const { pageId, operationToken, text } = batch
    if (!isCurrentRemoteOperationToken(operationToken) || text.length === 0) {
      return
    }
    closeSelectPopupForPageInput()
    try {
      await dispatchRemoteTypingBatch({
        batch,
        runtimeWorktree,
        isCurrentRemoteOperationToken
      })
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
