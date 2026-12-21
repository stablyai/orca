import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn()
  }
}))

import { parseAiVaultSearchIpcResponse } from './ai-vault-bridge'

describe('parseAiVaultSearchIpcResponse', () => {
  it('passes stale-cursor, malformed-cursor, and unavailable variants through intact', () => {
    expect(
      parseAiVaultSearchIpcResponse(
        { kind: 'stale-cursor', generation: 4, expectedGeneration: 3 },
        false
      )
    ).toEqual({ kind: 'stale-cursor', generation: 4, expectedGeneration: 3 })
    expect(parseAiVaultSearchIpcResponse({ kind: 'stale-cursor', generation: 2 }, false)).toEqual({
      kind: 'stale-cursor',
      generation: 2
    })
    expect(parseAiVaultSearchIpcResponse({ kind: 'malformed-cursor' }, false)).toEqual({
      kind: 'malformed-cursor'
    })
    expect(
      parseAiVaultSearchIpcResponse({ kind: 'unavailable', reason: 'not-ready' }, false)
    ).toEqual({ kind: 'unavailable', reason: 'not-ready' })
  })

  it('rejects malformed responses without dereferencing null or non-array hits', () => {
    for (const invalid of [
      null,
      {},
      { kind: 'results', hits: null },
      { kind: 'results', hits: [null] },
      { kind: 'stale-cursor', generation: -1 },
      { kind: 'stale-cursor', generation: 1, expectedGeneration: 'bad' },
      { kind: 'unavailable', reason: 'bogus' }
    ]) {
      expect(() => parseAiVaultSearchIpcResponse(invalid, false)).toThrow(
        'Invalid session search response.'
      )
    }
  })
})
