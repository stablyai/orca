import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { injectHistoryEnv } from './terminal-history'
import { hashWorktreeId } from './terminal-history-id'

const failure = vi.hoisted(() => ({ armWrite: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const writeFileSync: typeof actual.writeFileSync = (path, data, options) => {
    if (failure.armWrite) {
      actual.writeFileSync(path, '{"worktreeId":"repo-1::/tmp/wt"', options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    actual.writeFileSync(path, data, options)
  }
  return { ...actual, writeFileSync }
})

const WORKTREE_ID = 'repo-1::/tmp/wt'

describe('terminal history meta atomic write', () => {
  let userDataDir: string
  let metaPath: string

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'orca-history-meta-atomic-'))
    installFakeAppEnvironment({ getPath: () => userDataDir })
    metaPath = join(userDataDir, 'terminal-history', hashWorktreeId(WORKTREE_ID), 'meta.json')
  })

  afterEach(() => {
    failure.armWrite = false
    rmSync(userDataDir, { recursive: true, force: true })
  })

  it('keeps the previous meta and no temp file when a write runs out of space', () => {
    injectHistoryEnv({}, WORKTREE_ID, '/bin/bash', '/tmp/wt')
    const before = readFileSync(metaPath, 'utf-8')

    failure.armWrite = true
    expect(() => injectHistoryEnv({}, WORKTREE_ID, '/usr/bin/fish', '/tmp/wt')).not.toThrow()

    expect(readFileSync(metaPath, 'utf-8')).toBe(before)
    expect(readdirSync(join(userDataDir, 'terminal-history', hashWorktreeId(WORKTREE_ID)))).toEqual(
      ['meta.json']
    )
  })
})
