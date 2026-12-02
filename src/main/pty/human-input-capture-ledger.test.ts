import { describe, expect, it } from 'vitest'
import { HumanInputCaptureLedger } from './human-input-capture-ledger'

const terminalHandle = 'term_1'
const incarnationId = 'process_1'

describe('human input capture ledger', () => {
  it('settles only the contiguous prefix across out-of-order write and rejection', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture()
    const second = ledger.capture()
    const third = ledger.capture()
    expect([first, second, third]).toEqual([1, 2, 3])
    ledger.settle(third, 'rejected')
    ledger.settle(second, 'written')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toEqual({
      capturedThrough: 3,
      settledThrough: 0,
      hasPending: true
    })
    ledger.settle(first, 'cancelled')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toEqual({
      capturedThrough: 3,
      settledThrough: 3,
      hasPending: false
    })
  })

  it('invalidates the watermark after ambiguous delivery', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture()
    ledger.settle(first, 'unknown')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
    expect(() => ledger.capture()).toThrow('invalidated')
  })

  it('requires the same terminal incarnation and retires on replacement', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    ledger.settle(ledger.capture(), 'written')
    expect(ledger.readKnownWriteDisposition(terminalHandle, 'process_2')).toBeNull()
    expect(ledger.readKnownWriteDisposition('term_2', incarnationId)).toBeNull()
    ledger.retire()
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })

  it('does not settle a throwing write as written', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture()
    expect(() =>
      ledger.writeCaptured(first, () => {
        throw new Error('write failed')
      })
    ).toThrow('write failed')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })

  it('settles a completed synchronous write', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture()
    const written: string[] = []
    ledger.writeCaptured(first, () => {
      written.push('key')
    })
    expect(written).toEqual(['key'])
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)?.settledThrough).toBe(1)
  })

  it('treats an asynchronous write as unknown until a separate settlement protocol exists', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture()
    expect(() => ledger.writeCaptured(first, async () => {})).toThrow('unknown disposition')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })

  it('invalidates on duplicate or unrecognized settlement', () => {
    const ledger = new HumanInputCaptureLedger(terminalHandle, incarnationId)
    const first = ledger.capture()
    ledger.settle(first, 'written')
    expect(() => ledger.settle(first, 'written')).toThrow('Unknown or already settled')
    expect(ledger.readKnownWriteDisposition(terminalHandle, incarnationId)).toBeNull()
  })
})
