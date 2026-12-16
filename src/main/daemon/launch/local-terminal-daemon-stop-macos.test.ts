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

it.skipIf(process.platform === 'win32')(
  'pins an endpointless launchd job at preview and blocks finish after a replacement',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-retired-'))
    const dir = daemonRuntimeDirFor(root)
    const label = macDaemonJobLabel(root, PROTOCOL_VERSION, 'primary-ho')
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
          getDaemonSocketPath(dir),
          '--token',
          getDaemonTokenPath(dir),
          '--pid-record',
          getDaemonPidPath(dir),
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
        JSON.stringify([
          false,
          PROTOCOL_VERSION,
          pid,
          start,
          'confirmed',
          String(start),
          'primary-ho'
        ])
      ])
      const draining = JSON.stringify([
        false,
        PROTOCOL_VERSION,
        pid,
        start + 100,
        nonce,
        String(start)
      ])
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
