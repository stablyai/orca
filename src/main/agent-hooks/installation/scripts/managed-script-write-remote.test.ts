import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDiskSftp } from '../remote/local-disk-sftp.test-fixture'
import { writeManagedScriptRemote } from './managed-script-write-remote'

const SCRIPT = '#!/bin/sh\necho orca-managed-hook\n'

// POSIX only: the remote writer targets POSIX SSH hosts and Windows has no execute bits.
describe.skipIf(process.platform === 'win32')('writeManagedScriptRemote', () => {
  let dir: string
  let scriptPath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-managed-hook-remote-'))
    scriptPath = join(dir, 'claude-hook.sh')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  // Explicit chmod so the fixture mode does not depend on the process umask.
  function writeFixture(mode: number): void {
    writeFileSync(scriptPath, SCRIPT)
    chmodSync(scriptPath, mode)
  }

  it('leaves an unchanged 0755 script untouched instead of chmod-bumping ctime', async () => {
    writeFixture(0o755)
    const sftp = localDiskSftp()
    const chmod = vi.spyOn(sftp, 'chmod')
    await writeManagedScriptRemote(sftp, scriptPath, SCRIPT)
    expect(chmod).not.toHaveBeenCalled()
  })

  it('still repairs the mode of an unchanged script in place', async () => {
    writeFixture(0o644)
    const inode = statSync(scriptPath).ino
    const sftp = localDiskSftp()
    const chmod = vi.spyOn(sftp, 'chmod')
    await writeManagedScriptRemote(sftp, scriptPath, SCRIPT)
    expect(chmod).toHaveBeenCalledTimes(1)
    expect(statSync(scriptPath).mode & 0o7777).toBe(0o755)
    expect(statSync(scriptPath).ino).toBe(inode)
  })
})
