import { describe, expect, it } from 'vitest'
import {
  HumanInputCaptureLedger,
  type HumanInputCaptureMetadata
} from './human-input-capture-ledger'

const terminalHandle = 'term_1'
const incarnationId = 'process_1'
const input = (
  exactData: string,
  source: HumanInputCaptureMetadata['source'] = 'renderer-xterm-data'
) => ({ source, exactData })
const written = (exactData: string) =>
  ({ disposition: 'written', evidence: 'transport-accepted', exactData }) as const
const rejected = (exactData: string) =>
  ({ disposition: 'rejected', evidence: 'transport-rejected', exactData }) as const
const cancelled = (exactData: string) =>
  ({ disposition: 'cancelled', evidence: 'producer-cancelled', exactData }) as const

describe('human input capture ledger', () => {
  it('settles only the contiguous prefix across out-of-order write and rejection', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture(input('key'))
    const second = ledger.capture(input('\x1b[200~pasted\x1b[201~'))
    const third = ledger.capture(input('IME', 'renderer-ime-commit'))
    expect([first, second, third]).toEqual([1, 2, 3])
    ledger.settle(third, rejected('IME'))
    ledger.settle(second, written('\x1b[200~pasted\x1b[201~'))
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toEqual({
      capturedThrough: 3,
      settledThrough: 0,
      hasPending: true,
      appliedThrough: null
    })
    ledger.settle(first, cancelled('key'))
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toEqual({
      capturedThrough: 3,
      settledThrough: 3,
      hasPending: false,
      appliedThrough: null
    })
  })

  it('invalidates the watermark after ambiguous delivery', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture(input('a'))
    ledger.settle(first, { disposition: 'unknown', evidence: 'unverifiable', exactData: 'a' })
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
    expect(() => ledger.capture(input('b'))).toThrow('invalidated')
  })

  it('requires the same terminal incarnation and retires on replacement', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    ledger.settle(ledger.capture(input('a')), written('a'))
    expect(ledger.readKnownWriteDisposition(terminalHandle, 'process_2')).toBeNull()
    expect(ledger.readKnownWriteDisposition('term_2', incarnationId)).toBeNull()
    ledger.retire()
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })

  it('preserves the exact captured data through the synchronous writer', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const exactData = '\x1b[200~漢字\r\n\x1b[201~'
    const first = ledger.capture(input(exactData))
    const sent: string[] = []
    ledger.writeCaptured(first, (data) => sent.push(data))
    expect(sent).toEqual([exactData])
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toEqual({
      capturedThrough: 1,
      settledThrough: 1,
      hasPending: false,
      appliedThrough: null
    })
  })

  it('invalidates if settlement names different bytes, including an IME rewrite', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture(input('かな', 'renderer-ime-commit'))
    expect(() => ledger.settle(first, written('仮名'))).toThrow('differs from captured data')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })

  it('does not settle a throwing or asynchronous write as written', () => {
    const failed = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = failed.capture(input('key'))
    expect(() =>
      failed.writeCaptured(first, () => {
        throw new Error('write failed')
      })
    ).toThrow('write failed')
    expect(failed.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()

    const asyncLedger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const second = asyncLedger.capture(input('key'))
    expect(() => asyncLedger.writeCaptured(second, async () => {})).toThrow('unknown disposition')
    expect(asyncLedger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })

  it('invalidates on duplicate or unrecognized settlement', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture(input('a', 'cli'))
    ledger.settle(first, written('a'))
    expect(() => ledger.settle(first, written('a'))).toThrow('Unknown or already settled')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })
})
