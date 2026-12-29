import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { createSshLookupReceipt } from '../system-ssh-host-key-args'
import { writeSshTestClient } from '../testing/ssh-client.test-fixture'
import { runSftpBatch } from './system-ssh-sftp-transfer'

const target: SshTarget = {
  id: 'test',
  label: 'test',
  host: 'example.test',
  port: 2222,
  username: 'me'
}

afterEach(() => vi.unstubAllEnvs())

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

it.skipIf(process.platform === 'win32')(
  'stops the ssh that a cancelled sftp left behind before releasing its lookup receipt',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca sftp cancel '))
    const sftp = join(dir, 'sftp')
    const started = join(dir, 'started')
    const resume = join(dir, 'resume')
    const lookupReceipt = createSshLookupReceipt(join(dir, 'known_hosts'))
    // The child closes the inherited pipes, so only the process group shows that it is still running.
    writeSshTestClient(
      sftp,
      `(
  exec >/dev/null 2>&1
  while [ ! -e "$RESUME" ]; do sleep 0.05; done
  : > "$RECEIPT"
) &
echo $! > "$STARTED.tmp" && mv "$STARTED.tmp" "$STARTED"
wait
`
    )
    vi.stubEnv('ORCA_SYSTEM_SFTP_PATH', sftp)
    const controller = new AbortController()
    let pid = 0
    try {
      const batch = runSftpBatch(target, ['quit'], {
        sshPath: '/usr/bin/false',
        signal: controller.signal,
        lookupReceipt,
        env: { RECEIPT: lookupReceipt.path, RESUME: resume, STARTED: started }
      })
      const cancelled = expect(batch).rejects.toThrow('System SSH operation was cancelled')
      await vi.waitFor(() => expect(existsSync(started)).toBe(true), 5_000)
      pid = Number(readFileSync(started, 'utf8'))
      controller.abort()
      await cancelled

      // A child that outlived the batch now performs its host key lookup.
      writeFileSync(resume, '')
      await vi.waitFor(() => expect(isRunning(pid)).toBe(false), 5_000)
      expect(existsSync(lookupReceipt.path)).toBe(false)
    } finally {
      controller.abort()
      writeFileSync(resume, '')
      if (pid) {
        await vi.waitFor(() => expect(isRunning(pid)).toBe(false), 5_000)
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
