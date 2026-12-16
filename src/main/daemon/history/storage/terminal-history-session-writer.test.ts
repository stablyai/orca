import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TerminalHistorySessionWriter } from './terminal-history-session-writer'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

// The retry helper binds node:fs/promises.rename while a plain writer binds node:fs promises.rename, so both carry the mock.
const renameMock = vi.hoisted(() => ({ fn: vi.fn<typeof NodeFsPromises.rename>() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  renameMock.fn.mockImplementation(actual.rename)
  return { ...actual, rename: renameMock.fn }
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return { ...actual, promises: { ...actual.promises, rename: renameMock.fn } }
})

const snapshot: TerminalSnapshot = {
  snapshotAnsi: 'hello world\r\n',
  scrollbackAnsi: '',
  rehydrateSequences: '',
  cwd: '/tmp',
  modes: {
    bracketedPaste: false,
    mouseTracking: false,
    applicationCursor: false,
    alternateScreen: false
  },
  cols: 80,
  rows: 24,
  scrollbackLines: 0
}

describe('TerminalHistorySessionWriter', () => {
  let dir: string
  let writer: TerminalHistorySessionWriter

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'history-writer-test-'))
    writer = new TerminalHistorySessionWriter(dir, true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    renameMock.fn.mockClear()
    rmSync(dir, { recursive: true, force: true })
  })

  it('publishes the checkpoint through a transient Windows rename EPERM', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    renameMock.fn.mockRejectedValueOnce(
      Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    )

    const result = await writer.checkpoint(snapshot)

    expect(result).toEqual({ result: 'committed' })
    expect(JSON.parse(readFileSync(writer.checkpointPath, 'utf8')).snapshotAnsi).toBe(
      'hello world\r\n'
    )
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })
})
