import { expect, it } from 'vitest'
import { AttachInputScanner, HELD_SEQUENCE_FLUSH_MS } from './terminal-attach-input-scanner'

const keys = (text: string) => ({ kind: 'keys', text })
const reply = (text: string) => ({ kind: 'reply', text })

it('detaches on Ctrl-\\ then q in any encoding, even split across reads, and forwards the rest unchanged', () => {
  const split = new AttachInputScanner()
  expect(split.scan('ls\u001c')).toEqual({ parts: [keys('ls')], detach: false })
  expect(split.scan('q')).toEqual({ parts: [], detach: true })

  const kitty = new AttachInputScanner()
  expect(kitty.scan('a\u001b[92;5uq')).toEqual({ parts: [keys('a')], detach: true })
  expect(new AttachInputScanner().scan('\u001b[27;5;92~q').detach).toBe(true)

  const encodedSplit = new AttachInputScanner()
  expect(encodedSplit.scan('\u001b[92;5')).toEqual({ parts: [], detach: false })
  expect(encodedSplit.scan('uq').detach).toBe(true)

  const literal = new AttachInputScanner()
  expect(literal.scan('\u001c\u001cq')).toEqual({ parts: [keys('\u001cq')], detach: false })
  expect(literal.scan('\u001cx\u001b[A')).toEqual({
    parts: [keys('\u001cx\u001b[A')],
    detach: false
  })
})

it('separates query replies from keys across reads, sends a held lone Escape as a key, and leaves pastes alone', () => {
  const scanner = new AttachInputScanner()
  scanner.observeOutput('\u001b[6n')
  scanner.observeOutput('\u001b[?')
  scanner.observeOutput('6n')
  expect(scanner.scan('a\u001b[1;1Rb\u001b[12;')).toEqual({
    parts: [keys('a'), reply('\u001b[1;1R'), keys('b')],
    detach: false
  })
  expect(scanner.scan('40R')).toEqual({ parts: [reply('\u001b[12;40R')], detach: false })
  // Shift-F3 is a cursor report nobody asked for, so it stays a key.
  expect(scanner.scan('\u001b[1;2R').parts).toEqual([keys('\u001b[1;2R')])

  expect(scanner.scan('\u001b').parts).toEqual([])
  expect(scanner.scan('', true).parts).toEqual([keys('\u001b')])

  const paste = '\u001b[200~x\u001b[1;1R\u001c q\u001b[201~'
  expect(scanner.scan(paste.slice(0, 12)).parts).toEqual([keys(paste.slice(0, 12))])
  expect(scanner.scan(paste.slice(12, -2)).parts).toEqual([keys(paste.slice(12, -6))])
  expect(scanner.scan(paste.slice(-2)).parts).toEqual([keys(paste.slice(-6))])
})

it('keeps a paste end marker and a reply fragment whole across the flush delay, and detaches on kitty q', () => {
  const scanner = new AttachInputScanner()
  expect(scanner.scan('\u001b[200~x\u001b[20').parts).toEqual([keys('\u001b[200~x')])
  expect(scanner.flushAfterMs).toBe(null)
  expect(scanner.scan('1~\u001c').parts).toEqual([keys('\u001b[201~')])
  expect(scanner.scan('\u001b[113;2u').detach).toBe(true)

  const colon = new AttachInputScanner()
  expect(colon.scan('\u001c\u001b[113;2:')).toEqual({ parts: [], detach: false })
  expect(colon.scan('1u')).toEqual({ parts: [], detach: true })

  const split = new AttachInputScanner()
  split.observeOutput('\u001b[6n')
  expect(split.scan('\u001b[1;4').parts).toEqual([])
  expect(split.flushAfterMs).toBe(HELD_SEQUENCE_FLUSH_MS)
  expect(split.scan('0R').parts).toEqual([reply('\u001b[1;40R')])

  // Alt-[ and a typed Alt-Shift-P burst wait out the longer delay, then go out as keys.
  const csiSplit = new AttachInputScanner()
  csiSplit.observeOutput('\u001b[6n')
  expect(csiSplit.scan('\u001b[').parts).toEqual([])
  expect(csiSplit.flushAfterMs).toBe(HELD_SEQUENCE_FLUSH_MS)
  expect(csiSplit.scan('', true).parts).toEqual([keys('\u001b[')])
  expect(csiSplit.scan('\u001bPl').parts).toEqual([])
  expect(csiSplit.scan('', true).parts).toEqual([keys('\u001bPl')])
  expect(csiSplit.scan('\u001b[').parts).toEqual([])
  expect(csiSplit.scan('12;40R').parts).toEqual([reply('\u001b[12;40R')])
  expect(csiSplit.scan('\u001b[').parts).toEqual([])
  expect(csiSplit.scan('c').parts).toEqual([keys('\u001b[c')])

  expect(new AttachInputScanner().scan('\u001b[92;5u\u001b[113u').detach).toBe(true)
  expect(new AttachInputScanner().scan('\u001b[113u')).toEqual({
    parts: [keys('\u001b[113u')],
    detach: false
  })
})

it('keeps the detach armed across kitty release, repeat and modifier events, and takes an explicit kitty press', () => {
  expect(new AttachInputScanner().scan('\u001b[92;5:1uq').detach).toBe(true)

  const events = new AttachInputScanner()
  expect(events.scan('\u001b[92;5u\u001b[92;5:2u\u001b[92;5:3')).toEqual({
    parts: [keys('\u001b[92;5:2u')],
    detach: false
  })
  expect(events.scan('u\u001b[57442;1:3u\u001b[57441;2u\u001b[113;2u')).toEqual({
    parts: [keys('\u001b[92;5:3u\u001b[57442;1:3u\u001b[57441;2u')],
    detach: true
  })

  const other = new AttachInputScanner()
  expect(other.scan('\u001b[92;5u\u001b[97;1u')).toEqual({
    parts: [keys('\u001c\u001b[97;1u')],
    detach: false
  })
})
