import { expect, it } from 'vitest'
import { TerminalInputSequenceLedger } from './terminal-input-sequence-ledger'

it.each([
  { limit: 'session waiters', counts: [128], bytes: 1 },
  { limit: 'host waiters', counts: [127, 128, 128, 128, 1], bytes: 1 },
  { limit: 'session bytes', counts: [2], bytes: 8 * 1024 * 1024 },
  { limit: 'host bytes', counts: [1, 2, 2, 2, 1], bytes: 8 * 1024 * 1024 }
])(
  'bounds joined receipts by $limit and releases abandoned and settled callers',
  async ({ counts, bytes }) => {
    for (const outcome of ['applied', 'refused', 'delivery-unknown', 'partial'] as const) {
      const ledger = new TerminalInputSequenceLedger()
      const gate = Promise.withResolvers<void>()
      const abort = new AbortController()
      const binding = (owner: number) => ({
        ptyId: `pty${owner}`,
        processIncarnation: 'process',
        generation: 1
      })
      const tokens = counts.map((_, owner) =>
        ledger.openStrictSession(`phone${owner}`, binding(owner))!
      )
      let writes = 0
      const send = (owner: number, signal?: AbortSignal, seq = 1) =>
        ledger.admitStrict(
          `pty${owner}`,
          `phone${owner}`,
          tokens[owner],
          seq,
          bytes,
          'same',
          () => {},
          async () => {
            await gate.promise
            writes += 1
            return outcome
          },
          signal
        )
      const receipts: ReturnType<typeof send>[] = []
      let canceled: ReturnType<typeof send> | undefined
      let cancelOwner = 0
      for (const [owner, count] of counts.entries()) {
        receipts.push(send(owner))
        const drain = ledger.drain(`pty${owner}`, `phone${owner}`, new AbortController().signal)
        expect(drain).toBeDefined()
        expect(ledger.drain(`pty${owner}`, `phone${owner}`, abort.signal)).toBe(drain)
        await expect(send(owner, undefined, 2)).resolves.toEqual({ kind: 'resend', appliedSeq: 0 })
        for (let n = 1; n < count; n += 1) {
          if (!canceled) {
            cancelOwner = owner
            canceled = send(owner, abort.signal)
          } else {
            receipts.push(send(owner))
          }
        }
      }
      await expect(send(0)).resolves.toEqual({
        kind: 'delivery-unknown',
        appliedSeq: 1,
        unverifiable: 'transport_settlement_lost'
      })
      abort.abort(new Error('receipt canceled'))
      await expect(canceled).rejects.toThrow('receipt canceled')
      receipts.push(send(cancelOwner))
      gate.resolve()
      const expected = {
        kind:
          outcome === 'refused' ? 'resend' : outcome === 'partial' ? 'delivery-unknown' : outcome,
        unverifiable: outcome === 'partial' ? 'partial_write' : undefined,
        appliedSeq: outcome === 'refused' ? 0 : 1
      }
      await expect(Promise.all(receipts)).resolves.toEqual(
        Array.from({ length: counts.reduce((a, b) => a + b, 0) }, () => ({ ...expected }))
      )
      await expect(send(0)).resolves.toEqual(expected)
      expect(writes).toBe(counts.length)
      for (let owner = 0; owner < counts.length; owner += 1) {
        expect(ledger.isClosing(`pty${owner}`, `phone${owner}`)).toBe(true)
        ledger.resume(`pty${owner}`, `phone${owner}`)
        const next = ledger.openStrictSession(`phone${owner}`, binding(owner))
        expect(next).not.toBeNull()
        tokens[owner] = next!
      }
      await send(0)
      expect(writes).toBe(counts.length + 1)
    }
  }
)
