import { expect, it, vi } from 'vitest'
import { RELAY_WRITE_CHUNK_CHARS } from '../daemon/protocol/daemon-provider-relay-protocol'
import { RelayedProviderInput } from './relayed-provider-input'
it('retries full guide slices in order and tags only the first slice', async () => {
  const full = new Set<string>()
  const writes: unknown[] = []
  const input = new RelayedProviderInput(
    {
      state: () => 'attached',
      ready: async () => {},
      reattached: async () => {},
      write: async (...args) => {
        writes.push(args)
        if (args[1] && !full.has(args[0])) {
          full.add(args[0])
          throw new Error('Relay input is full')
        }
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
    [head, { guidePair: pair, guideAttachment: 'a' }],
    ['tail', { guideAttachment: 'a' }],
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

it('does not return a partially written guide as an unwritten refusal', async () => {
  const refused = vi.fn()
  const write = vi
    .fn()
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error('Guide attachment changed'))
  const input = new RelayedProviderInput(
    { state: () => 'attached', ready: async () => {}, reattached: async () => {}, write },
    async () => {}
  )
  const error = new Promise<Error>((resolve) => input.once('error', resolve))
  input.writeGuide(
    'x'.repeat(RELAY_WRITE_CHUNK_CHARS + 1),
    { sessionId: 's', p: 1, g: 2, clientMessageId: 'm2' },
    'old',
    refused,
    vi.fn()
  )
  await expect(error).resolves.toMatchObject({ message: 'Guide attachment changed' })
  expect(refused).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledTimes(2)
})
