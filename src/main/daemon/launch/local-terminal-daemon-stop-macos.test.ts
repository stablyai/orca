import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as processHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import * as processIdentity from '../endpoint/identity/daemon-process-identity-query'
import { daemonRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { macDaemonJobLabel } from '../executable-host/macos/macos-daemon-job-label'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import {
  isLocalTerminalDaemonLive,
  isTerminalDaemonTargetListed,
  listLocalTerminalDaemonTargets,
  stopLocalTerminalDaemons
} from './local-terminal-daemon-stop'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof processHost>()),
  runProcess: vi.fn()
}))

it.skipIf(process.platform === 'win32').each([73, PROTOCOL_VERSION])(
  'pins an endpointless v%i launchd job at preview and blocks finish after a replacement',
  async (protocol) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-retired-'))
    const dir = daemonRuntimeDirFor(root)
    const label = macDaemonJobLabel(root, protocol, 'primary-ho')
    const pid = 2_000_000_000
    const start = 1_700_000_000_000
    let nonce = 'confirmed'
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
      vi.spyOn(processIdentity, 'getPsProcessIdentityAsync').mockResolvedValue({
        startedAtMs: start,
        commandLine: ''
      })
      vi.mocked(processHost.runProcess).mockImplementation(async ({ args }) => {
        const argv = [
          '--socket',
          getDaemonSocketPath(dir, protocol),
          '--token',
          getDaemonTokenPath(dir, protocol),
          '--pid-record',
          getDaemonPidPath(dir, protocol),
          '--launch-nonce',
          nonce,
          '--login-session-watch'
        ]
        const stdout =
          args?.[0] === 'list'
            ? `${pid}\t0\t${label}\n`
            : `\tstate = running\n\tpid = ${pid}\n\targuments = {\n\t\t${argv.join('\n\t\t')}\n\t}\n`
        return { code: 0, signal: null, stdout, stderr: '', timedOut: false }
      })
      const targets = await listLocalTerminalDaemonTargets(root)
      expect(targets).toEqual([
        JSON.stringify([false, protocol, pid, start, 'confirmed', String(start), 'primary-ho'])
      ])
      const draining = JSON.stringify([false, protocol, pid, start + 100, nonce, String(start)])
      expect(isTerminalDaemonTargetListed(draining, targets)).toBe(true)
      nonce = 'replacement'
      expect(
        isTerminalDaemonTargetListed(draining, await listLocalTerminalDaemonTargets(root))
      ).toBe(false)
      await expect(stopLocalTerminalDaemons(root, targets)).rejects.toThrow(
        'different terminal daemon'
      )
      expect(await isLocalTerminalDaemonLive(root)).toBe(true)
    } finally {
      vi.restoreAllMocks()
      Object.defineProperty(process, 'platform', platform)
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'checks and releases every stopped registration beyond the live recovery limit',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-stopped-'))
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const labels = new Set(
      Array.from({ length: 33 }, (_, index) => macDaemonJobLabel(root, index + 1))
    )
    let starting = true
    let running = false
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
      vi.mocked(processHost.runProcess).mockImplementation(async ({ args }) => {
        const result = { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
        if (args?.[0] === 'list') {
          return {
            ...result,
            stdout: [...labels]
              .map((label, i) => `${running ? i + 10 : '-'}\t0\t${label}`)
              .join('\n')
          }
        }
        const label = args?.[1]?.split('/').at(-1) ?? ''
        if (!labels.has(label)) {
          return { ...result, code: 113, stderr: 'Could not find service' }
        }
        if (args?.[0] === 'bootout') {
          labels.delete(label)
          return result
        }
        const pending = starting && label === macDaemonJobLabel(root, 33)
        return {
          ...result,
          stdout: pending
            ? '\tstate = not running\n\truns = 0\n\tlast exit code = (never exited)\n'
            : '\tstate = not running\n'
        }
      })
      await expect(listLocalTerminalDaemonTargets(root)).rejects.toThrow('service state')
      starting = false
      running = true
      await expect(listLocalTerminalDaemonTargets(root)).rejects.toThrow('Too many')
      running = false
      await expect(listLocalTerminalDaemonTargets(root)).resolves.toEqual([])
      await stopLocalTerminalDaemons(root, [])
      expect(labels.size).toBe(0)
    } finally {
      vi.restoreAllMocks()
      Object.defineProperty(process, 'platform', platform)
      await rm(root, { recursive: true, force: true })
    }
  }
)
