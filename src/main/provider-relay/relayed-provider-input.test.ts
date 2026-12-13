import { expect, it, vi } from 'vitest'
import { RELAY_WRITE_CHUNK_CHARS } from '../daemon/protocol/daemon-provider-relay-protocol'
import { RelayedProviderInput } from './relayed-provider-input'
it('isolates a guide behind a buffered answer and tags only the first slice', async () => {
  const writes: unknown[] = []
  const input = new RelayedProviderInput(
    {
      state: () => 'attached',
      ready: async () => {},
      reattached: async () => {},
      write: async (...args) => {
        writes.push(args)
      }
    },
    async () => {}
  )
  const pair = { sessionId: 's', p: 1, g: 2, clientMessageId: 'm2' }
  const head = 'x'.repeat(RELAY_WRITE_CHUNK_CHARS)
  input.cork()
  input.write('answer')
  input.writeGuide(
    `${head}tail`,
    pair,
    'a',
    () => {},
    () => {}
  )
  input.write('after')
  input.uncork()
  await input.settled
  expect(writes).toEqual([
    ['answer'],
    [head, { guidePair: pair, guideAttachment: 'a' }],
    ['tail', { guideAttachment: 'a' }],
    ['after']
  ])
})

it('refuses a guide before its first slice during reattachment and keeps stdin usable', async () => {
  const write = vi.fn(async () => {})
  const refused = vi.fn()
  const input = new RelayedProviderInput(
    { state: () => 'reattaching', ready: async () => {}, reattached: async () => {}, write },
    async () => {}
  )
  input.writeGuide(
    'guide',
    { sessionId: 's', p: 1, g: 2, clientMessageId: 'm2' },
    'old',
    refused,
    vi.fn()
  )
  await input.settled
  expect(refused).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
  expect(input.writable).toBe(true)
})
