import * as fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Spy on chmod rather than comparing ctimes: coarse Linux timestamps can hide a no-op chmod.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, chmodSync: vi.fn(actual.chmodSync) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return { ...actual, chmod: vi.fn(actual.chmod) }
})

import { refreshManagedScriptIfPresent } from './managed-hook-script-refresh'
import { writeManagedScript } from './managed-hook-script-write'

const SCRIPT = '#!/bin/sh\necho orca-managed-hook\n'

// POSIX only: Windows has no execute bits and the writers never chmod there.
describe.skipIf(process.platform === 'win32')('managed hook script write idempotence', () => {
  let dir: string
  let scriptPath: string

  beforeEach(() => {
    dir = fs.mkdtempSync(join(tmpdir(), 'orca-managed-hook-write-'))
    scriptPath = join(dir, 'claude-hook.sh')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // Explicit chmod so the fixture mode does not depend on the process umask.
  function writeFixture(mode: number): number {
    fs.writeFileSync(scriptPath, SCRIPT)
    fs.chmodSync(scriptPath, mode)
    vi.mocked(fs.chmodSync).mockClear()
    vi.mocked(fsPromises.chmod).mockClear()
    return fs.statSync(scriptPath).ino
  }

  it('writeManagedScript skips chmod for an up-to-date 0755 script', () => {
    writeFixture(0o755)
    writeManagedScript(scriptPath, SCRIPT)
    expect(fs.chmodSync).not.toHaveBeenCalled()
  })

  it('writeManagedScript repairs a wrong mode in place', () => {
    const inode = writeFixture(0o700)
    writeManagedScript(scriptPath, SCRIPT)
    expect(fs.statSync(scriptPath).mode & 0o777).toBe(0o755)
    expect(fs.statSync(scriptPath).ino).toBe(inode)
  })

  it('refreshManagedScriptIfPresent skips chmod for an up-to-date 0755 script', async () => {
    writeFixture(0o755)
    await expect(refreshManagedScriptIfPresent(scriptPath, SCRIPT)).resolves.toBe(true)
    expect(fsPromises.chmod).not.toHaveBeenCalled()
  })

  it('refreshManagedScriptIfPresent repairs a wrong mode in place', async () => {
    const inode = writeFixture(0o700)
    await expect(refreshManagedScriptIfPresent(scriptPath, SCRIPT)).resolves.toBe(true)
    expect(fs.statSync(scriptPath).mode & 0o777).toBe(0o755)
    expect(fs.statSync(scriptPath).ino).toBe(inode)
  })
})
