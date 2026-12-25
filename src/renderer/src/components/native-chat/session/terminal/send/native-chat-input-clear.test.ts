import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearThenWrite,
  clearUnsubmittedAgentInput,
  type NativeChatSendOptions
} from './native-chat-input-clear'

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

const delay = (_ms: number, fn: () => void): void => fn()

function clearThenWriteWith(options: NativeChatSendOptions) {
  const writeBody = vi.fn()
  const rejectClear = vi.fn()
  clearThenWrite('pty-1', options, delay, writeBody, rejectClear)
  return { writeBody, rejectClear }
}

describe('clearThenWrite requireEmptyInputLine', () => {
  beforeEach(() => {
    ptyInput.sendRuntimePtyInput.mockClear()
    ptyInput.sendRuntimePtyInputVerified.mockClear()
  })

  it('writes the body without clearing when the line reads empty at write time', () => {
    const { writeBody, rejectClear } = clearThenWriteWith({
      clearInput: '',
      readInputLine: () => '',
      requireEmptyInputLine: true
    })

    expect(writeBody).toHaveBeenCalledTimes(1)
    expect(rejectClear).not.toHaveBeenCalled()
    expect(ptyInput.sendRuntimePtyInputVerified).not.toHaveBeenCalled()
    expect(ptyInput.sendRuntimePtyInput).not.toHaveBeenCalled()
  })

  it.each([
    ['text typed after dispatch while the send waited in the queue', () => 'late terminal draft'],
    ['whitespace-only terminal text', () => '   '],
    ['an unreadable terminal line', () => null],
    ['no terminal reader', undefined]
  ] as const)('refuses without mutation with %s', (_label, readInputLine) => {
    const onWriteRejected = vi.fn()
    const { writeBody, rejectClear } = clearThenWriteWith({
      clearInput: '',
      readInputLine,
      requireEmptyInputLine: true,
      onWriteRejected
    })

    expect(writeBody).not.toHaveBeenCalled()
    expect(rejectClear).toHaveBeenCalledTimes(1)
    expect(onWriteRejected).toHaveBeenCalledTimes(1)
    expect(ptyInput.sendRuntimePtyInputVerified).not.toHaveBeenCalled()
    expect(ptyInput.sendRuntimePtyInput).not.toHaveBeenCalled()
  })
})

describe('clearUnsubmittedAgentInput', () => {
  beforeEach(() => {
    ptyInput.sendRuntimePtyInput.mockClear()
  })

  it('never clears for a require-empty send, whose line it never proved empty', () => {
    clearUnsubmittedAgentInput('pty-1', {
      readInputLine: () => '',
      requireEmptyInputLine: true
    })

    expect(ptyInput.sendRuntimePtyInput).not.toHaveBeenCalled()
  })

  it('still clears an ordinary send\u2019s own unsubmitted body', () => {
    clearUnsubmittedAgentInput('pty-1')

    expect(ptyInput.sendRuntimePtyInput).toHaveBeenCalledWith(
      'pty-1',
      expect.any(String),
      'driving',
      undefined
    )
  })
})
