import { expect, it } from 'vitest'
import type { PtyProviderBufferSnapshotOptions } from '../../../providers/pty/provider-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { serializeBudgetedMobileSnapshot } from '../../rpc/methods/terminal/terminal-snapshot-publication'

it('keeps a phone snapshot at its own depth while the local window reads deeper history', async () => {
  const runtime = new OrcaRuntimeService(null)
  let running = 0
  let overlapped = false
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    serializeProviderBuffer: async (_id: string, opts?: PtyProviderBufferSnapshotOptions) => {
      overlapped ||= running > 0
      running += 1
      await new Promise((resolve) => setImmediate(resolve))
      running -= 1
      const rows = opts?.scrollbackRows ?? 50_000
      return {
        data: `${'x'.repeat(98)}\r\n`.repeat(rows),
        cols: 120,
        rows: 24,
        seq: 1,
        source: 'headless'
      }
    }
  })
  runtime.registerPty('pty', 'repo::/worktree')
  runtime.synchronizePtyOutputSequenceFromProvider('pty', { value: 1, generation: 'continued' })

  const deep = runtime.serializeHiddenOutputRecoveryBuffer('pty', { scrollbackRows: 10_000 })
  const phone = serializeBudgetedMobileSnapshot(runtime, 'pty')

  expect((await deep)?.data.match(/\n/g)).toHaveLength(10_000)
  expect((await phone)?.data.match(/\n/g)).toHaveLength(1_000)
  // Overlapping history reads of one session fall back to its live rows.
  expect(overlapped).toBe(false)
})
