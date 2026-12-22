import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as VerifiedInput from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { sendNativeChatMessage, sendNativeChatTypedCommand } from './native-chat-runtime-send'

const ptyInput = vi.hoisted(() => ({
  sendRuntimePtyInput: vi.fn(),
  sendRuntimePtyInputVerified: vi.fn<typeof VerifiedInput.sendRuntimePtyInputVerified>(() =>
    Promise.resolve(true)
  )
}))
const real = vi.hoisted<Partial<typeof VerifiedInput>>(() => ({}))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-input-send', () => ({
  sendRuntimePtyInput: ptyInput.sendRuntimePtyInput
}))
vi.mock(
  '@/runtime/hosted-terminals/input/runtime-terminal-verified-input',
  async (importOriginal) => {
    Object.assign(real, await importOriginal<typeof VerifiedInput>())
    return { sendRuntimePtyInputVerified: ptyInput.sendRuntimePtyInputVerified }
  }
)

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

  // Real verified writer: without settlement a refused local write falls back to fire-and-forget.
  it('reports not-submitted when the host refuses the Enter', async () => {
    ptyInput.sendRuntimePtyInputVerified.mockImplementation(real.sendRuntimePtyInputVerified!)
    const write = vi.fn()
    const writeAccepted = vi.fn(async (_ptyId: string, data: string) => data !== '\r')
    vi.stubGlobal('window', { api: { pty: { writeAccepted, write } } })

    const handle = sendNativeChatTypedCommand('pty-refused-enter', '/clear', preserveEmptyLine)

    await expect(handle.outcome).resolves.toBe('not-submitted')
    expect(write).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('reports uncertain when the final Enter throws', async () => {
    ptyInput.sendRuntimePtyInputVerified.mockImplementation(async (_ptyId, data) => {
      if (data === '\r') {
        throw new Error('ack lost')
      }
      return true
    })
    const handle = sendNativeChatTypedCommand('pty-lost-enter', '/clear', preserveEmptyLine)

    await expect(handle.outcome).resolves.toBe('uncertain')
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

describe('sendNativeChatMessage requireEmptyInputLine delivery', () => {
  beforeEach(() => {
    ptyInput.sendRuntimePtyInput.mockClear()
    ptyInput.sendRuntimePtyInputVerified.mockClear()
    ptyInput.sendRuntimePtyInputVerified.mockResolvedValue(true)
  })

  it('reports submitted when the observed writes are accepted', async () => {
    let pasted = false
    ptyInput.sendRuntimePtyInputVerified.mockImplementation(async () => {
      pasted = true
      return true
    })
    const handle = sendNativeChatMessage('pty-accepted', '/clear', {
      ...preserveEmptyLine,
      readInputLine: () => (pasted ? '/clear' : '')
    })

    await expect(handle.outcome).resolves.toBe('submitted')
    expect(ptyInput.sendRuntimePtyInputVerified).toHaveBeenCalledWith(
      'pty-accepted',
      expect.any(String),
      'driving',
      expect.objectContaining({ requireWriteSettlement: true })
    )
  })

  it('reports not-submitted when the host refuses the paste', async () => {
    ptyInput.sendRuntimePtyInputVerified.mockResolvedValue(false)
    const handle = sendNativeChatMessage('pty-refused', '/clear', preserveEmptyLine)

    await expect(handle.outcome).resolves.toBe('not-submitted')
  })

  it('reports uncertain when delivery acknowledgment is lost', async () => {
    let pasted = false
    ptyInput.sendRuntimePtyInputVerified.mockImplementation(async () => {
      pasted = true
      throw new Error('ack lost')
    })
    const handle = sendNativeChatMessage('pty-unconfirmed', '/clear', {
      ...preserveEmptyLine,
      readInputLine: () => (pasted ? '/clear' : '')
    })

    await expect(handle.outcome).resolves.toBe('uncertain')
  })
})
