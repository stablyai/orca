import { describe, expect, it } from 'vitest'
import { serializePaneSnapshot } from './pane-snapshot-serialization'

type PaneSnapshotSerializer = Parameters<typeof serializePaneSnapshot>[0]
type PaneSnapshotTerminal = Parameters<typeof serializePaneSnapshot>[1]

function paneWithSavedCursor(savedX: number, savedY: number): PaneSnapshotTerminal {
  return {
    cols: 20,
    rows: 6,
    modes: { insertMode: false, originMode: false, wraparoundMode: true },
    buffer: {
      active: {
        type: 'normal',
        cursorX: 0,
        cursorY: 0,
        baseY: 0,
        getLine: () => undefined
      },
      normal: { length: 0 }
    },
    _core: {
      buffer: {
        savedX,
        savedY,
        savedOriginMode: false,
        savedWraparoundMode: true,
        ybase: 0
      }
    }
  } as unknown as PaneSnapshotTerminal
}

function recordingSerializer(calls: unknown[]): PaneSnapshotSerializer {
  return {
    serialize: (opts) => {
      calls.push(opts)
      return 'BODY'
    }
  } as unknown as PaneSnapshotSerializer
}

describe('serializePaneSnapshot', () => {
  it('carries the mounted pane saved cursor into the snapshot', () => {
    const calls: unknown[] = []
    const snapshot = serializePaneSnapshot(
      recordingSerializer(calls),
      paneWithSavedCursor(5, 2),
      500
    )

    expect(calls).toEqual([{ scrollback: 500 }])
    expect(snapshot).toContain('\x1b[3;6H\x1b7')
  })

  it('does not emit a saved cursor for the never-saved default register', () => {
    const snapshot = serializePaneSnapshot(recordingSerializer([]), paneWithSavedCursor(0, 0), 500)

    expect(snapshot).not.toContain('\x1b7')
    expect(snapshot).toBe('BODY\x1b[1;1H')
  })
})
