// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ConnectionStore from './shortcut-connection-store'

type Status = { connected: boolean }

function stubStatus(...answers: (Status | Error)[]): void {
  const status = vi.fn(async () => {
    const next = answers.shift()
    if (next instanceof Error || next === undefined) {
      throw next ?? new Error('no answer')
    }
    return next
  })
  vi.stubGlobal('window', { api: { shortcut: { status } } })
}

async function loadStore(): Promise<typeof ConnectionStore> {
  vi.resetModules()
  return import('./shortcut-connection-store')
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('shortcut connection store token-change notifications', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not treat the first status answer, or a failed read between equal answers, as a token change', async () => {
    stubStatus({ connected: true }, new Error('offline'), { connected: true })
    const store = await loadStore()
    const changed = vi.fn()
    store.onShortcutTokenChange(changed)

    store.refreshShortcutConnection()
    await settled()
    store.refreshShortcutConnection()
    await settled()
    store.refreshShortcutConnection()
    await settled()

    expect(changed).not.toHaveBeenCalled()
  })

  it('notifies when a known state flips, and when a token is saved or removed', async () => {
    stubStatus({ connected: false }, { connected: true })
    const store = await loadStore()
    const changed = vi.fn()
    store.onShortcutTokenChange(changed)

    store.refreshShortcutConnection()
    await settled()
    store.refreshShortcutConnection()
    await settled()
    expect(changed).toHaveBeenCalledTimes(1)

    store.setShortcutConnected(true)
    store.setShortcutConnected(false)
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it('flags a failed read until the next refresh starts', async () => {
    stubStatus(new Error('offline'), { connected: true })
    const store = await loadStore()

    store.refreshShortcutConnection()
    await settled()
    expect(store.isShortcutConnectionReadFailed()).toBe(true)

    store.refreshShortcutConnection()
    expect(store.isShortcutConnectionReadFailed()).toBe(false)
    await settled()
    expect(store.isShortcutConnectionReadFailed()).toBe(false)
  })

  it('reads a status answer with no body as a failed read, not a thrown error', async () => {
    vi.stubGlobal('window', { api: { shortcut: { status: async () => undefined } } })
    const store = await loadStore()

    store.refreshShortcutConnection()
    await settled()

    expect(store.isShortcutConnectionReadFailed()).toBe(true)
  })
})
