import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { execSecurityCommand } from './generic-password'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'keychain-'))
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'returns a read that finished while a stalled event loop passed its timeout (#79408)',
  async () => {
    const started = join(dir, 'started')
    const secret = 'k'.repeat(10_563)
    execFileSync('mkfifo', [started])
    writeFileSync(
      join(dir, 'security'),
      `#!/bin/sh\nprintf x > '${started}'\nprintf %s '${secret}'\n`,
      { mode: 0o755 }
    )

    const read = execSecurityCommand(['find-generic-password', '-w'], undefined, 1)
    // Blocks this event loop past the 1 ms timeout, until the fake security is running.
    execFileSync('cat', [started], { timeout: 10_000 })

    await expect(read).resolves.toEqual({ stdout: secret, stderr: '' })
  }
)
