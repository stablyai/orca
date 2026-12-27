import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { CheckpointAdmission } from './daemon-checkpoint-admission'

const harness = registerDaemonPtyAdapterHarness('orca-concurrent-deep-restores-')

afterEach(() => vi.useRealTimers())

it('brings eight terminals reopened at once back with rows the live window already dropped', async () => {
  const ids = Array.from({ length: 8 }, (_, index) => `deep-${index}`)
  for (const id of ids) {
    await harness.adapter.spawn({ cols: 80, rows: 24, sessionId: id, cwd: '/tmp' })
    for (let line = 1; line <= 2_000; line++) {
      harness.subprocess.emitData(`${id} line ${line}.\r\n`)
    }
  }
  await harness.adapter.disconnectOnly()

  const reopened = new DaemonPtyAdapter(harness.options)
  try {
    const attached = await Promise.all(
      ids.map((sessionId) => reopened.spawn({ cols: 80, rows: 24, sessionId, cwd: '/tmp' }))
    )
    expect(attached.map(({ snapshot }, i) => snapshot?.includes(`${ids[i]} line 1.`))).toEqual(
      ids.map(() => true)
    )
  } finally {
    reopened.dispose()
  }
})

it('hands freed slots to waiting sessions in order, never past four, and skips one that left', async () => {
  const admission = new CheckpointAdmission()
  const holders = ['a', 'b', 'c', 'd']
  expect(holders.map((id) => admission.tryAdmit(id))).toEqual([true, true, true, true])
  const order: string[] = []
  const waits = ['closed', 'first', 'second'].map((id) =>
    admission.admitWithin(id, 1_000).then((admitted) => order.push(`${id} ${admitted}`))
  )

  await expect(admission.admitWithin('first', 1_000)).resolves.toBe(false)
  admission.stopWaiting('closed')
  admission.release('a')
  expect(admission.tryAdmit('latecomer')).toBe(false)
  admission.release('b')
  await Promise.all(waits)

  expect(order).toEqual(['closed false', 'first true', 'second true'])
  expect(admission.isFull).toBe(true)
  for (const id of ['c', 'd', 'first', 'second']) {
    admission.release(id)
  }
  expect(holders.map((id) => admission.tryAdmit(id))).toEqual([true, true, true, true])
})

it('gives up when no slot opens in time, and later sessions do not wait until one does', async () => {
  vi.useFakeTimers()
  const admission = new CheckpointAdmission()
  for (const id of ['a', 'b', 'c', 'd']) {
    admission.tryAdmit(id)
  }
  const waiting = admission.admitWithin('waiting', 1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(waiting).resolves.toBe(false)
  await expect(admission.admitWithin('next', 1_000)).resolves.toBe(false)

  admission.release('a')
  await expect(admission.admitWithin('after', 1_000)).resolves.toBe(true)
  const waitingAgain = admission.admitWithin('again', 1_000)
  admission.release('b')
  await expect(waitingAgain).resolves.toBe(true)
})
