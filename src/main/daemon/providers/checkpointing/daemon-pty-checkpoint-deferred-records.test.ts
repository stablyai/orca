import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-checkpoint-deferred-')

const LINE = `${'x'.repeat(78)}\r\n`
// 1 MiB stays under the daemon's 2 MiB pending-output cap, so a drain returns every record.
const MIB_OF_OUTPUT = LINE.repeat(Math.ceil((1024 * 1024) / LINE.length))

async function spawnCoolingDownSession(): Promise<{
  id: string
  emitSettled: (data: string, marker: string) => Promise<void>
  writeSessionCheckpoint: () => Promise<'done' | 'deferred'>
}> {
  const { adapter } = harness
  const { id } = await adapter.spawn({ cols: 80, rows: 24, sessionId: 'deferred', cwd: '/tmp' })
  const { checkpoints } = adapter['parts']
  const emitSettled = async (data: string, marker: string): Promise<void> => {
    harness.subprocess.emitData(`${data}${marker}\r\n`)
    await vi.waitFor(async () => {
      expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data).toContain(marker)
    })
  }

  await emitSettled('', 'BEFORE_COOLDOWN')
  // A history-sized read commits a full checkpoint, which starts the cooldown.
  expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 5000 }))?.data).toContain(
    'BEFORE_COOLDOWN'
  )
  return {
    id,
    emitSettled,
    writeSessionCheckpoint: () =>
      checkpoints.writeSessionCheckpoint(id, { final: false, teardown: false })
  }
}

it('keeps the full history depth, each line once, when a burst overflowed the pending queue', async () => {
  const session = await spawnCoolingDownSession()

  // Undrained output past the cap makes the daemon drop some, so the drain reports lost records.
  let burst = ''
  for (let line = 1; line <= 40_000; line += 1) {
    burst += `${`burst-${line}-`.padEnd(78, 'x')}\r\n`
  }
  for (let at = 0; at < burst.length; at += 4_099) {
    harness.subprocess.emitData(burst.slice(at, at + 4_099))
  }
  await session.emitSettled('', 'AFTER_OVERFLOW')
  expect(await session.writeSessionCheckpoint()).toBe('deferred')

  const snapshot = await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  expect(snapshot?.data).toContain('AFTER_OVERFLOW')
  const lines = [...(snapshot?.data ?? '').matchAll(/burst-(\d+)-/g)].map((match) =>
    Number(match[1])
  )
  expect(lines.length).toBeGreaterThan(5_000)
  expect(lines).toEqual(lines.map((_, index) => 40_000 - lines.length + 1 + index))
})

it('keeps output drained into a full incremental log during checkpoint cooldown in the next history snapshot', async () => {
  const session = await spawnCoolingDownSession()

  // Each drained MiB appends to the log until its 5 MiB cap makes the append need a checkpoint.
  let marker = ''
  let result: 'done' | 'deferred' = 'done'
  for (let batch = 0; batch < 8 && result === 'done'; batch += 1) {
    marker = `LOG_BATCH_${batch}`
    await session.emitSettled(MIB_OF_OUTPUT, marker)
    result = await session.writeSessionCheckpoint()
  }
  expect(result).toBe('deferred')

  const snapshot = await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  expect(snapshot?.data).toContain(marker)
})
