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
  const write: (
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ) => Promise<'done' | 'deferred'> = Reflect.get(adapter, 'writeSessionCheckpoint').bind(adapter)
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
    writeSessionCheckpoint: () => write(id, { final: false, teardown: false })
  }
}

it('keeps output that overflowed the pending queue during checkpoint cooldown in the next history snapshot', async () => {
  const session = await spawnCoolingDownSession()

  // Three undrained MiB overflow the pending queue, so the drain reports dropped records.
  await session.emitSettled(MIB_OF_OUTPUT.repeat(3), 'AFTER_OVERFLOW')
  expect(await session.writeSessionCheckpoint()).toBe('deferred')

  const snapshot = await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  expect(snapshot?.data).toContain('AFTER_OVERFLOW')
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
