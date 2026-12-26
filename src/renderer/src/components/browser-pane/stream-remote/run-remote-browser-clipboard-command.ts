import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'
import {
  isStreamedBrowserClipboardKey,
  readStreamedBrowserClipboardText
} from '../../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'
import { copyFailedGrabToastMessage } from '../annotate/grab/grab-toast-messages'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  buildRemoteClipboardCommandExpression,
  buildRemoteCutDeleteExpression,
  readRemoteClipboardCommandResult,
  type RemoteBrowserClipboardChord,
  type RemoteBrowserClipboardCommand
} from './remote-browser-clipboard-command'
import type { RemoteBrowserRuntimeTarget } from './remote-browser-page-input-model'

/**
 * Copies or cuts in the streamed page onto this machine's clipboard. Returns the chord to forward
 * when the page script cannot reach the focused frame.
 */
export async function runRemoteClipboardCommand({
  command,
  chord,
  fallbackKey,
  target,
  params,
  isCurrent,
  onTooLarge,
  onCopied,
  onCopyFallback
}: {
  command: RemoteBrowserClipboardCommand
  chord: RemoteBrowserClipboardChord | null
  fallbackKey: string
  target: RemoteBrowserRuntimeTarget
  params: { worktree: string; page: string }
  isCurrent: () => boolean
  onTooLarge: () => void
  onCopied: (text: string) => void
  onCopyFallback?: () => void | Promise<string | null>
}): Promise<string | null> {
  const rpcOptions = { timeoutMs: 15_000, suppressFeatureInteraction: true }
  const cutId = createBrowserUuid()
  const expression = buildRemoteClipboardCommandExpression(command, chord, cutId)
  const { text, cutPending, forwardKeypress, tooLarge, grabEligible } =
    readRemoteClipboardCommandResult(
      await callRuntimeRpc(target, 'browser.eval', { ...params, expression }, rpcOptions)
    )
  if (forwardKeypress) {
    return fallbackKey
  }
  if (!isCurrent()) {
    return null
  }
  if (tooLarge) {
    onTooLarge()
    return null
  }
  if (!text) {
    if (grabEligible) {
      const copied = await onCopyFallback?.()
      if (copied) {
        onCopied(copied)
      }
    }
    return null
  }
  // Why: the terminal write is verified, so a cut never deletes text that missed the clipboard.
  try {
    await (cutPending
      ? window.api.ui.writeTerminalClipboardText(text)
      : window.api.ui.writeClipboardText(text))
  } catch (error) {
    // Why: a newer copy superseded this write; the page keeps its text and the newer copy reports.
    if (isSupersededClipboardWriteError(error)) {
      return null
    }
    throw error
  }
  onCopied(text)
  // Why: delete only once the text is on our clipboard, so a failed write never loses it.
  if (cutPending && isCurrent()) {
    const deleteExpression = buildRemoteCutDeleteExpression(cutId)
    await callRuntimeRpc(
      target,
      'browser.eval',
      { ...params, expression: deleteExpression },
      rpcOptions
    )
  }
  return null
}

export async function writeRemoteStreamedClipboardText(
  reply: unknown,
  onCopied?: (text: string) => void
): Promise<void> {
  const text = readStreamedBrowserClipboardText(reply)
  if (text !== undefined) {
    await window.api.ui.writeClipboardText(text).then(
      () => onCopied?.(text),
      (error) => {
        if (!isSupersededClipboardWriteError(error)) {
          toast.error(copyFailedGrabToastMessage())
        }
      }
    )
  }
}

/** Sends a keypress to a streamed page and writes any clipboard text a site copy button produced. */
export async function sendRemoteKeypressWithClipboard(
  target: RemoteBrowserRuntimeTarget,
  params: { worktree: string; page: string },
  key: string,
  rpcOptions: { timeoutMs: number; suppressFeatureInteraction: boolean },
  isCurrent: () => boolean,
  onCopied: (text: string) => void
): Promise<void> {
  const captureClipboard = isStreamedBrowserClipboardKey(key)
  const result = await callRuntimeRpc(
    target,
    'browser.keypress',
    { ...params, key, ...(captureClipboard ? { captureClipboard: true } : {}) },
    rpcOptions
  )
  if (captureClipboard && isCurrent()) {
    await writeRemoteStreamedClipboardText(result, onCopied)
  }
}
