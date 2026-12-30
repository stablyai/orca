import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ResumableSha256 } from './transcript-prefix-hasher'

describe('ResumableSha256', () => {
  it('matches node:crypto across chunk boundaries, copies and a saved state', () => {
    const data = randomBytes(10_000)
    for (const cuts of [[0], [1, 63, 64, 65], [55, 56, 57, 119, 120], [4_096, 9_999]]) {
      const hasher = new ResumableSha256()
      let previous = 0
      for (const cut of [...cuts, data.length]) {
        hasher.update(data.subarray(previous, cut))
        previous = cut
        const expected = createHash('sha256').update(data.subarray(0, cut)).digest('hex')
        expect(hasher.copy().digest('hex')).toBe(expected)
        expect(hasher.digest('hex')).toBe(expected)
        const saved = ResumableSha256.fromState(JSON.parse(JSON.stringify(hasher.exportState())))
        expect(saved?.digest('hex')).toBe(expected)
      }
    }
    expect(new ResumableSha256().digest('hex')).toBe(createHash('sha256').digest('hex'))
  })

  it('refuses malformed saved states', () => {
    const state = new ResumableSha256().update(Buffer.from('abc')).exportState()
    expect(ResumableSha256.fromState({ ...state, length: 4 })).toBeNull()
    expect(ResumableSha256.fromState({ ...state, h: [1, 2, 3] })).toBeNull()
    expect(ResumableSha256.fromState('state')).toBeNull()
  })
})
