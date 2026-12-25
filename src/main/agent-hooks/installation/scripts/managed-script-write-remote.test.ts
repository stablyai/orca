import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

  it('reports skipped publication even when permission returns during cleanup', async () => {
    let allowed = true
    const sftp = localDiskSftp({
      onBeforeWrite: () => {
        allowed = false
      }
    })
    const unlink = sftp.unlink.bind(sftp)
    sftp.unlink = (path, callback) => {
      allowed = true
      unlink(path, callback)
    }
    const published = await writeManagedScriptRemote(sftp, scriptPath, SCRIPT, () => allowed)
    expect(allowed).toBe(true)
    expect(published).toBe(false)
    expect(existsSync(scriptPath)).toBe(false)
  })

  it('still repairs the mode of an unchanged script in place', async () => {
    writeFixture(0o644)
    const inode = statSync(scriptPath).ino
    const sftp = localDiskSftp()
    expect(await writeManagedScriptRemote(sftp, scriptPath, SCRIPT, () => false)).toBe(false)
    expect(statSync(scriptPath).mode & 0o7777).toBe(0o644)
    expect(await writeManagedScriptRemote(sftp, scriptPath, SCRIPT)).toBe(true)
    expect(statSync(scriptPath).mode & 0o7777).toBe(0o755)
    expect(statSync(scriptPath).ino).toBe(inode)
  })
})
