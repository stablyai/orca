// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SupersededClipboardWriteError } from '../../../../../shared/clipboard/clipboard-text'
import { beginAsyncClipboardCopy } from '@/lib/clipboard/clipboard-copy-order'

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: toastMocks
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

const { callRuntimeRpc } = await import('@/runtime/rpc/calls/runtime-rpc-call')
const { runRemoteClipboardCommand, writeRemoteStreamedClipboardText } =
  await import('./run-remote-browser-clipboard-command')

const copiedReply = { result: JSON.stringify({ text: 'selected text' }) }

function installClipboard(writeClipboardText: (text: string) => Promise<void>): void {
  Reflect.set(window, 'api', {
    ui: {
      writeClipboardText,
      writeTerminalClipboardText: writeClipboardText,
      clipboardWriteRevision: () => 0
    }
  })
}

function commandArgs(onCopied = vi.fn()) {
  return {
    command: 'copy' as const,
    chord: null,
    fallbackKey: 'Control+C',
    target: { kind: 'environment' as const, environmentId: 'env-1' },
    params: { worktree: 'wt', page: 'page' },
    isCurrent: () => true,
    onTooLarge: vi.fn(),
    onCopied
  }
}

afterEach(() => {
  vi.clearAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('remote streamed browser clipboard writes', () => {
  it('does not report a failed copy when a newer clipboard write superseded it', async () => {
    let rejectWrite: (error: Error) => void = () => {}
    installClipboard(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectWrite = reject
        })
    )
    const onCopied = vi.fn()
    const pending = writeRemoteStreamedClipboardText({ clipboardText: 'selected text' }, onCopied)
    // Another copy starts before this write settles, and the older write is abandoned.
    beginAsyncClipboardCopy()
    rejectWrite(new SupersededClipboardWriteError('Clipboard write superseded'))
    await pending
    expect(toastMocks.error).not.toHaveBeenCalled()
    expect(onCopied).not.toHaveBeenCalled()
  })

  it('still reports a write that failed for any other reason', async () => {
    installClipboard(() => Promise.reject(new Error('Clipboard write is unavailable')))
    const onCopied = vi.fn()
    await writeRemoteStreamedClipboardText({ clipboardText: 'selected text' }, onCopied)
    expect(toastMocks.error).toHaveBeenCalledTimes(1)
    expect(onCopied).not.toHaveBeenCalled()
  })

  it('ignores a superseded clipboard write from a remote copy command', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(copiedReply)
    installClipboard(() =>
      Promise.reject(new SupersededClipboardWriteError('Clipboard write superseded'))
    )
    const onCopied = vi.fn()
    await expect(runRemoteClipboardCommand(commandArgs(onCopied))).resolves.toBeNull()
    expect(onCopied).not.toHaveBeenCalled()
  })

  it('still rejects a remote copy command whose clipboard write failed for another reason', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(copiedReply)
    installClipboard(() => Promise.reject(new Error('Clipboard write is unavailable')))
    const onCopied = vi.fn()
    await expect(runRemoteClipboardCommand(commandArgs(onCopied))).rejects.toThrow(
      'Clipboard write is unavailable'
    )
    expect(onCopied).not.toHaveBeenCalled()
  })
})
