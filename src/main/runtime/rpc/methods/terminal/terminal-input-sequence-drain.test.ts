import { expect, it } from 'vitest'
import {
  TerminalInputSequenceLedger,
  type TerminalInputAdmission
} from './terminal-input-sequence-ledger'

it('drains only the admitted strict prefix until a new subscription resumes admission', async () => {
  const ledger = new TerminalInputSequenceLedger()
  const binding = { ptyId: 'pty', processIncarnation: 'process', generation: 1 }
  const token = ledger.openStrictSession('phone', binding)!
  const gate = Promise.withResolvers<void>()
  const writes: string[] = []
  const send = (seq: number, text: string) =>
    ledger.admitStrict(
      'pty',
      'phone',
      token,
      seq,
      text.length,
      text,
      () => {},
      async () => {
        await gate.promise
        writes.push(text)
        return 'applied'
      }
    )
  const first = send(1, 'text')
  const interrupt = send(2, '\x03')
  const drain = ledger.drain('pty', 'phone', new AbortController().signal)
  expect(drain).toBeDefined()
  expect(ledger.openStrictSession('phone', binding)).toBeNull()
  const fresh = send(3, 'fresh')
  const duplicate = send(1, 'text')
  await expect(send(1, 'different')).resolves.toEqual({ kind: 'resend', appliedSeq: 0 })
  gate.resolve()
  await expect(first).resolves.toEqual({ kind: 'applied', appliedSeq: 1 })
  await expect(duplicate).resolves.toEqual({ kind: 'applied', appliedSeq: 1 })
  await expect(interrupt).resolves.toEqual({ kind: 'applied', appliedSeq: 2 })
  await drain
  await expect(fresh).resolves.toEqual({ kind: 'resend', appliedSeq: 0 })
  expect(ledger.isClosing('pty', 'phone')).toBe(true)
  expect(ledger.openStrictSession('phone', binding)).toBeNull()
  await expect(send(2, '\x03')).resolves.toEqual({ kind: 'applied', appliedSeq: 2 })
  expect(writes).toEqual(['text', '\x03'])
  ledger.finishLeave('pty', 'phone')
  ledger.resume('pty', 'phone')
  expect(ledger.isClosing('pty', 'phone')).toBe(false)
  const next = ledger.openStrictSession('phone', binding)!
  const uncertain = Promise.withResolvers<void>()
  const original = ledger.admitStrict(
    'pty',
    'phone',
    next,
    1,
    1,
    'same',
    () => {},
    async () => {
      await uncertain.promise
      return 'delivery-unknown'
    }
  )
  const closing = ledger.drain('pty', 'phone', new AbortController().signal)
  const uncertainDuplicate = ledger.admitStrict(
    'pty',
    'phone',
    next,
    1,
    1,
    'same',
    () => {},
    async () => {
      throw new Error('duplicate must not write')
    }
  )
  uncertain.resolve()
  await original
  await closing
  await expect(uncertainDuplicate).resolves.toEqual({ kind: 'delivery-unknown', appliedSeq: 1 })
  ledger.resume('pty', 'phone')
})

it.each([
  { limit: 'session waiters', counts: [128], bytes: 1 },
  { limit: 'host waiters', counts: [127, 128, 128, 128, 1], bytes: 1 },
  { limit: 'session bytes', counts: [2], bytes: 8 * 1024 * 1024 },
  { limit: 'host bytes', counts: [1, 2, 2, 2, 1], bytes: 8 * 1024 * 1024 }
])(
  'bounds joined receipts by $limit and releases abandoned and settled callers',
  async ({ counts, bytes }) => {
    for (const outcome of ['applied', 'refused', 'delivery-unknown'] as const) {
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
      const send = (owner: number, signal?: AbortSignal) =>
        ledger.admitStrict(
          `pty${owner}`,
          `phone${owner}`,
          tokens[owner],
          1,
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
      const receipts: Promise<TerminalInputAdmission>[] = []
      let canceled: Promise<TerminalInputAdmission> | undefined
      let cancelOwner = 0
      for (const [owner, count] of counts.entries()) {
        receipts.push(send(owner))
        ledger.drain(`pty${owner}`, `phone${owner}`, new AbortController().signal)
        for (let n = 1; n < count; n += 1) {
          if (!canceled) {
            cancelOwner = owner
            canceled = send(owner, abort.signal)
          } else {
            receipts.push(send(owner))
          }
        }
      }
      await expect(send(0)).resolves.toEqual({ kind: 'resend', appliedSeq: 0 })
      abort.abort(new Error('receipt canceled'))
      await expect(canceled).rejects.toThrow('receipt canceled')
      receipts.push(send(cancelOwner))
      expect(writes).toBe(0)
      gate.resolve()
      const expected = {
        kind: outcome === 'refused' ? 'resend' : outcome,
        appliedSeq: outcome === 'refused' ? 0 : 1
      }
      await expect(Promise.all(receipts)).resolves.toEqual(
        Array.from({ length: counts.reduce((a, b) => a + b, 0) }, () => ({ ...expected }))
      )
      expect(writes).toBe(counts.length)
      for (let owner = 0; owner < counts.length; owner += 1) {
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
