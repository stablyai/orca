import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TERMINAL_SCROLLBACK_REPLAY_BYTE_LIMIT } from '../../../shared/terminal/replay/terminal-scrollback-limits'
import { readTerminalScrollbackSnapshot } from './terminal-scrollback-snapshot-nonblocking-reads'
import { writeTerminalScrollbackSnapshotSync } from './terminal-scrollback-snapshots'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('readTerminalScrollbackSnapshot', () => {
  it('does not start the replay tail with what the cut left of an SGR', async () => {
    const storage = { snapshotRoot: mkdtempSync(join(tmpdir(), 'orca-scrollback-')) }
    roots.push(storage.snapshotRoot)
    const leftover = '1;31;21m'
    const lineStart = 'é line\r\n'
    // Size the file so the replay cut lands right after `\x1b[38;2;4`.
    const visible =
      lineStart +
      'x'.repeat(TERMINAL_SCROLLBACK_REPLAY_BYTE_LIMIT - Buffer.byteLength(leftover + lineStart))
    const buffer = `${'é'.repeat(5000)}\x1b[38;2;4${leftover}${visible}`
    const ref = writeTerminalScrollbackSnapshotSync({ tabId: 't', leafId: 'l', buffer, storage })

    expect(await readTerminalScrollbackSnapshot(ref ?? '', storage)).toBe(visible)
  })
})
