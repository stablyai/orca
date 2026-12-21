import { expect, it } from 'vitest'
import { TerminalInputSequenceLedger } from './terminal-input-sequence-ledger'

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
