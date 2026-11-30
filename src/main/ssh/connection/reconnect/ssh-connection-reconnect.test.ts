import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnectionReconnector } from './ssh-connection-reconnect'

afterEach(() => {
  vi.useRealTimers()
})

describe('SshConnectionReconnector', () => {
  it('abandons a background attempt that never settles and redials through the ladder', async () => {
    vi.useFakeTimers()
    let generation = 0
    let status: SshConnectionStatus = 'connected'
    const dialed: number[] = []
    const reconnector = new SshConnectionReconnector({
      targetId: 'host',
      label: 'host',
      isDisposed: () => false,
      status: () => status,
      isAwaitingCredential: () => false,
      hasOpenCredentialPrompt: () => false,
      claimGeneration: () => ++generation,
      currentGeneration: () => generation,
      isCurrentAttempt: (attempt) => attempt === generation,
      attemptConnect: (attempt) => {
        dialed.push(attempt)
        status = 'connecting'
        if (dialed.length === 1) {
          return new Promise<void>(() => {})
        }
        status = 'connected'
        return Promise.resolve()
      },
      closeTransportsForReconnect: () => {
        generation += 1
      },
      setReconnectAttempt: () => {},
      setState: (next) => {
        status = next
      }
    })
    reconnector.markInitialConnect()

    reconnector.scheduleReconnect()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(dialed).toEqual([1])
    expect(status).toBe('connecting')

    await vi.advanceTimersByTimeAsync(150_000)
    expect(status).toBe('reconnecting')

    await vi.advanceTimersByTimeAsync(30_000)
    expect(dialed).toEqual([1, 3])
    expect(status).toBe('connected')
  })
})
