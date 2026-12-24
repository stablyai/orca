import { assert, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamJson
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  sendSnapshotFrames,
  serializeBudgetedRequestedSnapshot
} from './terminal-snapshot-publication'

const PTY = 'pty-recovery-2031'

/** What the recovery image's wire header, sent after dropped output, says; the client's reading is tested beside its decoder. */
async function recoveryImageSubscription(
  runtime: OrcaRuntimeService
): Promise<boolean | undefined> {
  const serialized = await serializeBudgetedRequestedSnapshot(runtime, PTY, 0)
  assert(serialized)
  let start: Uint8Array<ArrayBufferLike> | undefined
  sendSnapshotFrames(
    (opcode, payload) => {
      if (opcode === TerminalStreamOpcode.SnapshotStart) {
        start = payload
      }
    },
    {
      kind: 'scrollback',
      cols: serialized.cols,
      rows: serialized.rows,
      reason: 'ack-pending-overflow',
      seq: serialized.seq,
      mode2031Subscribed: serialized.mode2031Subscribed,
      data: serialized.data
    }
  )
  assert(start)
  const header = decodeTerminalStreamJson<{ seq?: number; mode2031Subscribed?: boolean }>(start)
  expect(header?.seq).toEqual(expect.any(Number))
  return header?.mode2031Subscribed
}

it('tells a viewer that missed the bytes whether the program still holds mode 2031', async () => {
  const runtime = new OrcaRuntimeService()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 })
  })
  try {
    runtime.onPtyData(PTY, '$ omp\r\n\x1b[?2031h', 1)
    expect(await recoveryImageSubscription(runtime)).toBe(true)
    // The withdrawal fell inside the dropped burst: only the image can retire the viewer's registry.
    runtime.onPtyData(PTY, '\x1b[?2031l$ ', 2)
    expect(await recoveryImageSubscription(runtime)).toBe(false)
  } finally {
    await runtime.onPtyExit(PTY, 0)
  }
})
