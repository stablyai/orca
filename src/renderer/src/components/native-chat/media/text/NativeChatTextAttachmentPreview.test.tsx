// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachmentTextSource } from '../../../../../../shared/attachment-text/attachment-text-source'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'
import type { Translate } from '@/i18n/use-translate'

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: toastMocks
}))

import { exportTextAttachment } from './NativeChatTextAttachmentPreview'

const t = ((_key: string, defaultValue?: string) => defaultValue ?? _key) as Translate

function createSource(copyResult: () => Promise<string>) {
  const source = new AttachmentTextSource('/tmp/agent-output.txt', async () => {
    throw new Error('unused')
  })
  vi.spyOn(source, 'copyText').mockImplementation(copyResult)
  return source
}

describe('exportTextAttachment', () => {
  const writeClipboardText = vi.fn()

  beforeEach(() => {
    toastMocks.success.mockReset()
    toastMocks.error.mockReset()
    writeClipboardText.mockReset()
    Reflect.set(window, 'api', {
      ui: { writeClipboardText }
    })
  })

  it('copies text attachment contents and shows a success toast', async () => {
    writeClipboardText.mockResolvedValue(undefined)
    const source = createSource(async () => 'agent log output')
    const setBusy = vi.fn()
    const setBusyAction = vi.fn()
    const setError = vi.fn()
    const onCopied = vi.fn()

    await exportTextAttachment({
      action: 'copy',
      path: '/tmp/agent-output.txt',
      source,
      setBusy,
      setBusyAction,
      setError,
      onCopied,
      t
    })

    expect(writeClipboardText).toHaveBeenCalledWith('agent log output')
    expect(onCopied).toHaveBeenCalledTimes(1)
    expect(toastMocks.success).toHaveBeenCalledWith('Copied contents')
    expect(toastMocks.error).not.toHaveBeenCalled()
    expect(setError).toHaveBeenCalledTimes(1)
    expect(setError).toHaveBeenCalledWith('')
    expect(setBusy).toHaveBeenNthCalledWith(1, true)
    expect(setBusy).toHaveBeenNthCalledWith(2, false)
    expect(setBusyAction).toHaveBeenNthCalledWith(1, 'copy')
    expect(setBusyAction).toHaveBeenNthCalledWith(2, null)
  })

  it('shows an error toast without leaking raw IPC errors on clipboard failure', async () => {
    writeClipboardText.mockRejectedValue(
      new Error("Error invoking remote method 'clipboard:writeText': Error: xclip failed")
    )
    const source = createSource(async () => 'agent log output')
    const setBusy = vi.fn()
    const setBusyAction = vi.fn()
    const setError = vi.fn()
    const onCopied = vi.fn()

    await exportTextAttachment({
      action: 'copy',
      path: '/tmp/agent-output.txt',
      source,
      setBusy,
      setBusyAction,
      setError,
      onCopied,
      t
    })

    expect(onCopied).not.toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(toastMocks.error).toHaveBeenCalledWith('Failed to copy contents', {
      description: undefined
    })
    expect(setError).toHaveBeenCalledTimes(1)
    expect(setError).toHaveBeenCalledWith('')
    expect(setBusy).toHaveBeenLastCalledWith(false)
    expect(setBusyAction).toHaveBeenLastCalledWith(null)
  })

  it('includes the vetted description when clipboard text is too large', async () => {
    const oversizedError = new Error(
      "Error invoking remote method 'clipboard:writeText': Error: " +
        CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR
    )
    writeClipboardText.mockRejectedValue(oversizedError)
    const source = createSource(async () => 'agent log output')
    const setError = vi.fn()
    const onCopied = vi.fn()

    await exportTextAttachment({
      action: 'copy',
      path: '/tmp/agent-output.txt',
      source,
      setBusy: vi.fn(),
      setBusyAction: vi.fn(),
      setError,
      onCopied,
      t
    })

    expect(onCopied).not.toHaveBeenCalled()
    expect(toastMocks.error).toHaveBeenCalledWith('Failed to copy contents', {
      description: 'The text is too large to copy.'
    })
    expect(setError).toHaveBeenCalledTimes(1)
    expect(setError).toHaveBeenCalledWith('')
  })

  it('skips toast and state updates if disposed before clipboard write fails', async () => {
    const source = createSource(async () => 'agent log output')
    writeClipboardText.mockImplementation(async () => {
      source.dispose()
      throw new Error('clipboard unavailable')
    })
    const setBusy = vi.fn()
    const setBusyAction = vi.fn()
    const setError = vi.fn()
    const onCopied = vi.fn()

    await exportTextAttachment({
      action: 'copy',
      path: '/tmp/agent-output.txt',
      source,
      setBusy,
      setBusyAction,
      setError,
      onCopied,
      t
    })

    expect(onCopied).not.toHaveBeenCalled()
    expect(toastMocks.error).not.toHaveBeenCalled()
    expect(setError).toHaveBeenCalledTimes(1)
    expect(setBusy).toHaveBeenCalledTimes(1)
    expect(setBusyAction).toHaveBeenCalledTimes(1)
  })

  it('keeps the preview error banner when reading attachment text fails', async () => {
    const source = createSource(async () => {
      throw new Error('This file is too large to copy. Save it instead.')
    })
    const setError = vi.fn()

    await exportTextAttachment({
      action: 'copy',
      path: '/tmp/agent-output.txt',
      source,
      setBusy: vi.fn(),
      setBusyAction: vi.fn(),
      setError,
      onCopied: vi.fn(),
      t
    })

    expect(writeClipboardText).not.toHaveBeenCalled()
    expect(toastMocks.error).not.toHaveBeenCalled()
    expect(setError).toHaveBeenLastCalledWith('This file is too large to copy. Save it instead.')
  })
})
