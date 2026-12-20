import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sendNativeChatTypedCommand } from './native-chat-runtime-send'

const ptyInput = vi.hoisted(() => ({
  sendRuntimePtyInput: vi.fn(),
  sendRuntimePtyInputVerified: vi.fn(() => Promise.resolve(true))
}))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-input-send', () => ({
  sendRuntimePtyInput: ptyInput.sendRuntimePtyInput
}))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-verified-input', () => ({
  sendRuntimePtyInputVerified: ptyInput.sendRuntimePtyInputVerified
}))

const preserveEmptyLine = {
  clearInput: '',
  readInputLine: () => '',
  requireEmptyInputLine: true
}

describe('sendNativeChatTypedCommand requireEmptyInputLine', () => {
  beforeEach(() => {
    ptyInput.sendRuntimePtyInput.mockClear()
    ptyInput.sendRuntimePtyInputVerified.mockClear()
    ptyInput.sendRuntimePtyInputVerified.mockResolvedValue(true)
  })

  it('refuses without typing when the line gained text while the send waited', async () => {
    const handle = sendNativeChatTypedCommand('pty-late-line', '/clear', {
      ...preserveEmptyLine,
      readInputLine: () => 'late terminal draft'
    })

    await expect(handle.outcome).resolves.toBe('not-submitted')
    expect(ptyInput.sendRuntimePtyInputVerified).not.toHaveBeenCalled()
    expect(ptyInput.sendRuntimePtyInput).not.toHaveBeenCalled()
  })

  it('types the command without a clearing Ctrl+U when the line reads empty', async () => {
    const handle = sendNativeChatTypedCommand('pty-empty-line', '/clear', preserveEmptyLine)

    await expect(handle.outcome).resolves.toBe('submitted')
    expect(ptyInput.sendRuntimePtyInputVerified).toHaveBeenCalledWith(
      'pty-empty-line',
      '/',
      'driving',
      expect.objectContaining({ isCancelled: expect.any(Function) })
    )
    expect(ptyInput.sendRuntimePtyInputVerified.mock.calls).toHaveLength('/clear'.length + 1)
  })

  it('does not clear on rejection for a require-empty send', async () => {
    ptyInput.sendRuntimePtyInputVerified.mockResolvedValue(false)
    const handle = sendNativeChatTypedCommand('pty-reject-preserve', '/clear', preserveEmptyLine)

    await expect(handle.outcome).resolves.toBe('not-submitted')
    expect(ptyInput.sendRuntimePtyInput).not.toHaveBeenCalled()
  })

  it('still clears its own partial command on rejection without the contract', async () => {
    ptyInput.sendRuntimePtyInputVerified.mockResolvedValue(false)
    const handle = sendNativeChatTypedCommand('pty-reject-plain', '/clear')

    await expect(handle.outcome).resolves.toBe('not-submitted')
    expect(ptyInput.sendRuntimePtyInputVerified).toHaveBeenCalledWith(
      'pty-reject-plain',
      '\x15',
      'driving',
      expect.objectContaining({ isCancelled: expect.any(Function) })
    )
    expect(ptyInput.sendRuntimePtyInput).toHaveBeenCalledWith(
      'pty-reject-plain',
      expect.any(String),
      'driving',
      undefined
    )
  })
})
