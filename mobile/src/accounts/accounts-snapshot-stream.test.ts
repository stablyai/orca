import { describe, expect, it } from 'vitest'
import { holdsAccountsStream, subscribeAccountsSnapshots } from './accounts-snapshot-stream'

function streamingClient() {
  let listener: ((payload: unknown) => void) | null = null
  let closed = 0
  return {
    client: {
      subscribe: (_method: string, _params: unknown, onData: (payload: unknown) => void) => {
        listener = onData
        return () => {
          closed += 1
        }
      }
    },
    push: (payload: unknown) => listener?.(payload),
    closed: () => closed
  }
}

const handlers = { onSnapshot: () => {}, onInvalidSnapshot: () => {}, onStreamError: () => {} }

describe('holdsAccountsStream', () => {
  it('counts a stream from subscribe until it is closed', () => {
    const stream = streamingClient()
    expect(holdsAccountsStream(stream.client)).toBe(false)
    const first = subscribeAccountsSnapshots(stream.client, handlers)
    const second = subscribeAccountsSnapshots(stream.client, handlers)
    expect(holdsAccountsStream(stream.client)).toBe(true)
    first()
    expect(holdsAccountsStream(stream.client)).toBe(true)
    second()
    second()
    expect(holdsAccountsStream(stream.client)).toBe(false)
    expect(stream.closed()).toBe(3)
  })

  it('stops counting a stream once the desktop reports it failed', () => {
    const stream = streamingClient()
    let errors = 0
    const close = subscribeAccountsSnapshots(stream.client, {
      ...handlers,
      onStreamError: () => {
        errors += 1
      }
    })
    stream.push({ type: 'error' })
    expect(errors).toBe(1)
    expect(holdsAccountsStream(stream.client)).toBe(false)
    close()
    expect(holdsAccountsStream(stream.client)).toBe(false)
  })

  it('keeps clients apart', () => {
    const held = streamingClient()
    const other = streamingClient()
    subscribeAccountsSnapshots(held.client, handlers)
    expect(holdsAccountsStream(other.client)).toBe(false)
  })
})
