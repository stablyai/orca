import { describe, expect, it } from 'vitest'
import {
  noteStructuredAgentSessionProviderReceived,
  readStructuredAgentSessionProviderReceipts,
  subscribeStructuredAgentSessionProviderReceipts
} from './structured-agent-session-provider-receipts'

describe('provider receipt cache', () => {
  it('never evicts a chat on screen and returns to its bound once chats close', () => {
    const watched = Array.from({ length: 40 }, (_, i) => `watched-${i}`)
    const unsubscribes = watched.map((id) => {
      const stop = subscribeStructuredAgentSessionProviderReceipts(id, () => {})
      noteStructuredAgentSessionProviderReceived(id, `${id}-message`)
      return stop
    })
    for (let i = 0; i < 100; i++) {
      noteStructuredAgentSessionProviderReceived(`other-${i}`, `other-${i}-message`)
    }
    for (const id of watched) {
      expect(readStructuredAgentSessionProviderReceipts(id).has(`${id}-message`)).toBe(true)
    }
    unsubscribes.forEach((stop) => stop())
    const held = [...watched, ...Array.from({ length: 100 }, (_, i) => `other-${i}`)].filter(
      (id) => readStructuredAgentSessionProviderReceipts(id).size > 0
    )
    expect(held.length).toBe(32)
  })
})
