import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { PORTS_HANDLERS } from './ports'

describe('orca ports --worktree', () => {
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = await mkdtemp(join(tmpdir(), 'orca-cli-ports-'))
  })

  afterEach(async () => {
    await rm(userDataPath, { recursive: true, force: true })
  })

  // An unset shell variable must not report the ports of the caller's own workspace.
  it.each([false, true])('rejects an empty selector before any lookup (--all: %s)', async (all) => {
    const flags = new Map<string, string | boolean>([['worktree', '']])
    if (all) {
      flags.set('all', true)
    }

    await expect(
      PORTS_HANDLERS.ports({
        flags,
        client: new RuntimeClient(userDataPath, undefined, null, null),
        cwd: userDataPath,
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing value for --worktree' })
  })
})
