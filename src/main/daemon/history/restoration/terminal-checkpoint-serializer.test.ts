import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { serializeTerminalCheckpointWithinLimit } from './terminal-checkpoint-serializer'

describe('serializeTerminalCheckpointWithinLimit', () => {
  it('preserves source synchronizedOutput (true, false, or omitted) in visible-only and binary-search trimmed checkpoints', async () => {
    const emulator = new HeadlessEmulator({ cols: 80, rows: 5, scrollback: 100 })
    try {
      const lines = Array.from(
        { length: 40 },
        (_, i) => `row-${String(i).padStart(3, '0')} ${'x'.repeat(60)}`
      ).join('\r\n')
      await emulator.write(lines)
      const base = emulator.getSnapshot()
      const { synchronizedOutput: _omitted, ...unknownModes } = base.modes
      const metadata = {
        cwd: '/tmp',
        generation: 1,
        pendingOutputSeq: 10,
        checkpointedAt: '2026-01-01T00:00:00.000Z'
      }

      const fullBytes = Buffer.byteLength(
        await serializeTerminalCheckpointWithinLimit(base, metadata, 1_000_000),
        'utf8'
      )
      const visibleSnap = emulator.getSnapshot({ scrollbackRows: 0 })
      const visibleOnlyBytes =
        Buffer.byteLength(
          await serializeTerminalCheckpointWithinLimit(visibleSnap, metadata, 1_000_000),
          'utf8'
        ) + 32
      const partialBudget = Math.floor((visibleOnlyBytes + fullBytes) / 2)

      for (const maxBytes of [visibleOnlyBytes, partialBudget]) {
        const openParsed = JSON.parse(
          await serializeTerminalCheckpointWithinLimit(
            { ...base, modes: { ...base.modes, synchronizedOutput: true } },
            metadata,
            maxBytes
          )
        )
        expect(openParsed.modes.synchronizedOutput).toBe(true)

        const unknownParsed = JSON.parse(
          await serializeTerminalCheckpointWithinLimit(
            { ...base, modes: unknownModes },
            metadata,
            maxBytes
          )
        )
        expect('synchronizedOutput' in unknownParsed.modes).toBe(false)

        const closedParsed = JSON.parse(
          await serializeTerminalCheckpointWithinLimit(
            { ...base, modes: { ...base.modes, synchronizedOutput: false } },
            metadata,
            maxBytes
          )
        )
        expect(closedParsed.modes.synchronizedOutput).toBe(false)
      }
    } finally {
      emulator.dispose()
    }
  })
})
