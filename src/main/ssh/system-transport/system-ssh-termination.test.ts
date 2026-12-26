import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isProcessAlive } from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { findSystemSsh } from './system-ssh-binary'
import { spawnSystemSshCommand } from './system-ssh-command'

function waitForPidFile(path: string): Promise<number> {
  return vi.waitFor(
    () => {
      const pid = Number.parseInt(readFileSync(path, 'utf-8'), 10)
      if (!(pid > 0)) {
        throw new Error(`no pid in ${path} yet`)
      }
      return pid
    },
    { timeout: 5_000, interval: 25 }
  )
}

function waitForExit(pid: number): Promise<void> {
  return vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false), {
    timeout: 2_000,
    interval: 25
  })
}

describe.skipIf(process.platform === 'win32')('terminateSystemSsh', () => {
  let dir = ''
  let proxyPid: number | null = null
  let cleanupSsh: (() => void) | null = null

  afterEach(() => {
    cleanupSsh?.()
    cleanupSsh = null
    if (proxyPid && isProcessAlive(proxyPid)) {
      process.kill(proxyPid, 'SIGKILL')
    }
    proxyPid = null
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
    dir = ''
  })

  function makeTempDir(): string {
    dir = mkdtempSync(join(tmpdir(), 'orca-ssh-termination-'))
    return dir
  }

  it.skipIf(!findSystemSsh())(
    'ends the real ProxyCommand child when a channel closes before OpenSSH finishes connecting',
    async () => {
      const configFile = join(makeTempDir(), 'ssh_config')
      const pidFile = join(dir, 'proxy.pid')
      writeFileSync(configFile, '')
      const channel = spawnSystemSshCommand(
        {
          id: 'proxy-target',
          label: 'proxy-target',
          source: 'manual',
          host: 'orca-unreachable.invalid',
          port: 22,
          username: 'orca',
          systemSshConnectionReuse: false,
          // Never answers the SSH banner, so ssh stays in its pre-session connect phase.
          proxyCommand: `/bin/sh -c 'echo $$ > "${pidFile}"; exec sleep 300'`
        },
        'true',
        { configFile, nonInteractive: true, closeStdin: true }
      )
      cleanupSsh = () => channel.close()
      channel.stderr.resume()
      channel.resume()
      // The proxy inherits ssh's stderr, so 'close' waits on it; 'exit' does not.
      const exited = new Promise<void>((resolve) => channel.once('exit', () => resolve()))
      proxyPid = await waitForPidFile(pidFile)

      channel.close()
      await exited

      await waitForExit(proxyPid)
    }
  )
})
