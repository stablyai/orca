import { describe, expect, it } from 'vitest'
import { LarkPairingCodeBook } from './lark-pairing-codes'

const APP = 'cli_a1b2c3d4e5f60001'
const HOUR_MS = 60 * 60 * 1_000

function wrongGuess(code: string): string {
  return `pair ${code === '100000' ? '100001' : '100000'}`
}

describe('LarkPairingCodeBook', () => {
  it('does not hand a guesser fresh attempts by re-minting a burned code', () => {
    let clock = 1_700_000_000_000
    const book = new LarkPairingCodeBook(() => clock)
    let accepted = 0
    let minted = 0
    // The setup dialog reads state every 2 s; each read asks for a code.
    for (let read = 0; read < 1_000; read += 1) {
      const code = book.ensure(APP)
      if (!code) {
        continue
      }
      minted += 1
      for (let sender = 0; sender < 10; sender += 1) {
        const live = book.getActive(APP)
        if (!live) {
          break
        }
        expect(
          book.consumeMatch(APP, `ou_guesser_${read}_${sender}`, wrongGuess(live), false)
        ).toBe(false)
        accepted += 1
      }
      clock += 2_000
    }
    expect(minted).toBe(3)
    expect(accepted).toBe(30)
    expect(book.ensure(APP)).toBeUndefined()

    clock += HOUR_MS
    expect(book.ensure(APP)).toMatch(/^\d{6}$/)
  })

  it('keeps a sender locked out across a re-minted code', () => {
    const book = new LarkPairingCodeBook(() => 1_700_000_000_000)
    const first = book.ensure(APP) ?? ''
    for (let i = 0; i < 5; i += 1) {
      book.consumeMatch(APP, 'ou_guesser', wrongGuess(first), false)
    }
    for (let i = 0; i < 5; i += 1) {
      book.consumeMatch(APP, `ou_other_${i}`, wrongGuess(first), false)
    }
    expect(book.getActive(APP)).toBeUndefined()
    const second = book.ensure(APP) ?? ''
    expect(second).not.toBe('')
    expect(book.consumeMatch(APP, 'ou_guesser', `pair ${second}`, false)).toBe(false)
    expect(book.consumeMatch(APP, 'ou_owner', `pair ${second}`, false)).toBe(true)
  })

  it('never counts ordinary messages, so the owner cannot lock themselves out of a shown code', () => {
    const book = new LarkPairingCodeBook(() => 1_700_000_000_000)
    const code = book.ensure(APP) ?? ''
    for (const text of ['hi', 'test', 'are you there?', code, '123456', 'pair me', 'pair']) {
      for (let i = 0; i < 5; i += 1) {
        expect(book.consumeMatch(APP, 'ou_owner', text, false)).toBe(false)
      }
    }
    expect(book.getActive(APP)).toBe(code)
    expect(book.consumeMatch(APP, 'ou_owner', `pair ${code}`, false)).toBe(true)
  })
})
