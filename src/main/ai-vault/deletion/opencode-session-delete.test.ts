import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type * as SessionDeleteCommand from './session-delete-command'

const { deleteOpenCodeSessionWithCli } = vi.hoisted(() => ({
  deleteOpenCodeSessionWithCli: vi.fn()
}))

vi.mock('./session-delete-command', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionDeleteCommand>()
  return { ...actual, deleteOpenCodeSessionWithCli }
})

const { deleteHostOpenCodeSession, resolveOpenCodeSessionRow } =
  await import('./opencode-session-delete')

let tempDir: string | null = null
const originalXdgDataHome = process.env.XDG_DATA_HOME

afterEach(() => {
  deleteOpenCodeSessionWithCli.mockReset()
  if (originalXdgDataHome === undefined) {
    delete process.env.XDG_DATA_HOME
  } else {
    process.env.XDG_DATA_HOME = originalXdgDataHome
  }
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

describe('resolveOpenCodeSessionRow', () => {
  it('accepts the scanned row shape of a database path plus a session id', () => {
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db', 'ses_a')).toEqual({
      dbPath: '/data/opencode/opencode.db',
      sessionId: 'ses_a'
    })
  })

  it('accepts the legacy synthetic db#session path', () => {
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db#ses_a', undefined)).toEqual({
      dbPath: '/data/opencode/opencode.db',
      sessionId: 'ses_a'
    })
  })

  it('preserves hashes in the database path and accepts other store names', () => {
    expect(
      resolveOpenCodeSessionRow('/home/a#b/.local/share/opencode/opencode.db', 'ses_a')
    ).toEqual({ dbPath: '/home/a#b/.local/share/opencode/opencode.db', sessionId: 'ses_a' })
    expect(resolveOpenCodeSessionRow('/data/history.db', 'ses_a')).toEqual({
      dbPath: '/data/history.db',
      sessionId: 'ses_a'
    })
  })

  it('rejects mismatched synthetic IDs, missing IDs, and flag/shell injection IDs', () => {
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db#ses_a', 'ses_b')).toBeNull()
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db', undefined)).toBeNull()
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db', '--standalone')).toBeNull()
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db', '-h')).toBeNull()
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db', 'ses_a;rm -rf /')).toBeNull()
    expect(resolveOpenCodeSessionRow('/data/opencode/opencode.db#--version', undefined)).toBeNull()
  })
})

describe('deleteHostOpenCodeSession', () => {
  it('rejects paths outside known OpenCode roots and deletes validated stores via CLI', async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-opencode-del-')))
    process.env.XDG_DATA_HOME = tempDir
    const dataDir = join(tempDir, 'opencode')
    mkdirSync(dataDir, { recursive: true })
    const dbPath = join(dataDir, 'opencode.db')
    writeFileSync(dbPath, '')

    const outsidePath = join(tempDir, 'other.db')
    writeFileSync(outsidePath, '')
    expect(
      await deleteHostOpenCodeSession({
        agent: 'opencode2',
        filePath: outsidePath,
        sessionId: 'ses_123',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslHomeDirs: []
      })
    ).toEqual({ outcome: 'rejected', agent: 'opencode2', reason: 'path-outside-known-roots' })
    expect(deleteOpenCodeSessionWithCli).not.toHaveBeenCalled()

    deleteOpenCodeSessionWithCli.mockResolvedValueOnce({ outcome: 'deleted' })
    expect(
      await deleteHostOpenCodeSession({
        agent: 'opencode2',
        filePath: dbPath,
        sessionId: 'ses_123',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslHomeDirs: []
      })
    ).toEqual({ outcome: 'deleted' })
    expect(deleteOpenCodeSessionWithCli).toHaveBeenCalledWith({
      dbPath,
      sessionId: 'ses_123'
    })
  })
})
