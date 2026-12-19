import { beforeEach, describe, expect, it } from 'vitest'
import { useFactoryWorkerChatStore } from './factory-worker-chat-store'

const worker = { ptyId: 'pty-1', name: 'dev-q-1', agent: 'claude' as const, sessionId: 's-1' }
const store = () => useFactoryWorkerChatStore.getState()

describe('factory worker chat store', () => {
  beforeEach(() => useFactoryWorkerChatStore.setState({ panesByPtyId: {}, pendingOpen: {} }))

  it('opens chat once per request, so switching back to the raw terminal sticks', () => {
    store().open(worker)
    expect(store().consumeOpen('pty-1')).toBe(true)
    expect(store().consumeOpen('pty-1')).toBe(false)
    expect(store().panesByPtyId['pty-1']).toEqual(worker)
  })

  it('does not reopen chat when the pane list is re-seeded', () => {
    store().open(worker)
    store().consumeOpen('pty-1')
    store().seed([worker])
    expect(store().consumeOpen('pty-1')).toBe(false)
  })
})
