import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'

const board = vi.hoisted(() => ({ text: '' }))
vi.mock('electron', () => ({
  clipboard: {
    writeText: async (text: string) => {
      board.text = text
    },
    readText: async () => board.text,
    clear: () => {
      board.text = ''
    }
  },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../browser-passwords/browser-password-reauth', () => ({
  confirmBrowserPasswordOwner: async () => true
}))
vi.mock('../../api-keys/api-key-store', () => ({
  apiKeyStore: () => ({ value: async () => ({ ok: true, value: 'made-up-key-value-0001' }) })
}))
vi.mock('../browser/browser-renderer-trust', () => ({ isTrustedBrowserRenderer: () => true }))

const { registerApiKeysIpcHandlers } = await import('./api-keys-ipc-handlers')

function copyHandler(): () => Promise<unknown> {
  const handlers = new Map<string, IpcHandleListener>()
  registerApiKeysIpcHandlers({ handle: (channel, listener) => handlers.set(channel, listener) })
  const copy = handlers.get('apiKeys:copy')
  if (!copy) {
    throw new Error('apiKeys:copy is not registered')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only event.sender, which the trust check mocked here ignores.
  return async () => copy({ sender: {} } as never, { id: 'k1' })
}

afterEach(() => {
  vi.useRealTimers()
  board.text = ''
})

describe('apiKeys:copy', () => {
  it('clears a key two minutes after its latest copy, not after an earlier one', async () => {
    vi.useFakeTimers()
    const copy = copyHandler()
    expect(await copy()).toEqual({ ok: true })
    await vi.advanceTimersByTimeAsync(110_000)
    expect(await copy()).toEqual({ ok: true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(board.text).toBe('made-up-key-value-0001')
    await vi.advanceTimersByTimeAsync(110_000)
    expect(board.text).toBe('')
  })
})
