import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

async function openFreshStore() {
  vi.resetModules()
  return import('./terminal-preferred-display-mode')
}

describe('terminal-preferred-display-mode', () => {
  beforeEach(async () => {
    const { default: storage } = await import('@react-native-async-storage/async-storage')
    await storage.removeItem('orca:terminal-preferred-display-modes-v1')
  })

  it('persists preferences across hydration without overwriting current-session writes', async () => {
    const firstSession = await openFreshStore()
    const keyA = firstSession.terminalDisplayModeScopeKey('host-1', 'docker-1', 'term-a')
    const keyB = firstSession.terminalDisplayModeScopeKey('host-1', 'docker-1', 'term-b')

    firstSession.setPreferredTerminalDisplayMode(keyA, 'phone')
    firstSession.setPreferredTerminalDisplayMode(keyB, 'desktop')
    await flushMicrotasks()

    const reopened = await openFreshStore()
    reopened.setPreferredTerminalDisplayMode(keyA, 'desktop')
    await reopened.hydratePreferredTerminalDisplayModes()

    expect(reopened.getPreferredTerminalDisplayMode(keyA)).toBe('desktop')
    expect(reopened.getPreferredTerminalDisplayMode(keyB)).toBe('desktop')
  })

  it('re-asserts phone width once when server reports desktop for a phone-preferred tab', async () => {
    const store = await openFreshStore()
    const scopeKey = store.terminalDisplayModeScopeKey('host-1', 'docker-1', 'term-a')
    store.setPreferredTerminalDisplayMode(scopeKey, 'phone')

    const sendRequest = vi.fn().mockResolvedValue({
      id: 'rpc-1',
      ok: true,
      result: { mode: 'auto', seq: 2 }
    })
    const adoptDisplayMode = vi.fn()
    const reasserter = store.createPreferredPhoneModeReasserter({
      scopeKey,
      handle: 'term-a',
      client: { sendRequest },
      clientId: 'client-1',
      covered: false,
      getViewport: () => ({ cols: 48, rows: 24 }),
      isCurrent: () => true,
      adoptDisplayMode
    })

    expect(reasserter.adoptInitial('desktop')).toBe(true)
    expect(adoptDisplayMode).toHaveBeenCalledWith('phone')
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest).toHaveBeenCalledWith('terminal.setDisplayMode', {
      terminal: 'term-a',
      mode: 'auto',
      client: { id: 'client-1', type: 'mobile' },
      viewport: { cols: 48, rows: 24 }
    })

    // Repeat snapshot on the same stream must not re-send.
    expect(reasserter.adoptInitial('desktop')).toBe(false)
    await flushMicrotasks()
  })

  it('does not re-assert when covered or already desktop-preferred, and clears phone preference on live desktop reclaim', async () => {
    const store = await openFreshStore()
    const scopeKey = store.terminalDisplayModeScopeKey('host-1', null, 'term-b')
    store.setPreferredTerminalDisplayMode(scopeKey, 'phone')

    const sendRequest = vi.fn().mockResolvedValue({
      id: 'rpc-1',
      ok: true,
      result: { mode: 'auto', seq: 3 }
    })
    const adoptDisplayMode = vi.fn()

    const coveredReasserter = store.createPreferredPhoneModeReasserter({
      scopeKey,
      handle: 'term-b',
      client: { sendRequest },
      clientId: 'client-1',
      covered: true,
      getViewport: () => ({ cols: 48, rows: 24 }),
      isCurrent: () => true,
      adoptDisplayMode
    })
    expect(coveredReasserter.adoptInitial('desktop')).toBe(false)
    expect(sendRequest).not.toHaveBeenCalled()

    const liveReasserter = store.createPreferredPhoneModeReasserter({
      scopeKey,
      handle: 'term-b',
      client: { sendRequest },
      clientId: 'client-1',
      covered: false,
      getViewport: () => ({ cols: 48, rows: 24 }),
      isCurrent: () => true,
      adoptDisplayMode
    })
    liveReasserter.adoptResized('desktop')
    expect(store.getPreferredTerminalDisplayMode(scopeKey)).toBe('desktop')
    expect(liveReasserter.adoptInitial('desktop')).toBe(false)
    expect(sendRequest).not.toHaveBeenCalled()
  })
})
