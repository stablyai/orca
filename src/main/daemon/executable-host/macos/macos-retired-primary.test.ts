import * as processHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import * as processIdentity from '../../endpoint/identity/daemon-process-identity-query'
import { getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import * as recovery from './macos-retired-daemon-recovery'
import {
  discoverRetiredMacPrimaries,
  recoverConfirmedMacPrimaries,
  RetiredMacPrimaryBlockedError
} from './macos-retired-primary'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof processHost>()),
  runProcess: vi.fn()
}))

it.skipIf(process.platform === 'win32')(
  'only the approved running standby may defer releasing the last slot until shutdown',
  async () => {
    const dir = getDaemonRuntimeDir()
    const start = 1_700_000_000_000
    const retired = { pid: 2_000_000_000, startedAtMs: start, launchNonce: 'protected' }
    const approved = { pid: retired.pid + 1, startedAtMs: start + 500, launchNonce: 'current' }
    const confirmed = [{ protocol: PROTOCOL_VERSION, suffix: undefined, owner: retired }]
    let standby = 'running'
    try {
      vi.stubGlobal('process', { ...process, platform: 'darwin', type: 'browser' })
      vi.spyOn(getAppEnvironment(), 'isPackaged').mockReturnValue(true)
      vi.spyOn(recovery, 'recoverRetiredMacDaemonJob').mockResolvedValue(false)
      vi.spyOn(processIdentity, 'getPsProcessIdentityAsync').mockResolvedValue({
        startedAtMs: start,
        commandLine: ''
      })
      vi.mocked(processHost.runProcess).mockImplementation(async ({ args }) => {
        const result = { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
        if (args?.[0] === 'list') {
          return { ...result, outputTruncated: true }
        }
        const isStandby = args?.[1]?.endsWith('.primary-ho')
        if (isStandby && args?.[0] === 'bootout' && standby === 'not running') {
          standby = 'missing'
          return result
        }
        if (isStandby && standby === 'missing') {
          return { ...result, code: 113, stderr: 'Could not find service' }
        }
        const owner = isStandby ? approved : retired
        const argv = [
          '--socket',
          getDaemonSocketPath(dir),
          '--token',
          getDaemonTokenPath(dir),
          '--pid-record',
          getDaemonPidPath(dir),
          '--launch-nonce',
          owner.launchNonce,
          '--login-session-watch'
        ]
        return {
          ...result,
          stdout: `\tstate = ${isStandby ? standby : 'running'}\n\tpid = ${owner.pid}\n\targuments = {\n\t\t${argv.join('\n\t\t')}\n\t}\n`
        }
      })
      await expect(discoverRetiredMacPrimaries()).resolves.toEqual([
        ...confirmed,
        {
          protocol: PROTOCOL_VERSION,
          suffix: 'primary-ho',
          owner: { ...approved, startedAtMs: start }
        }
      ])
      const recover = (owner?: typeof approved) =>
        recoverConfirmedMacPrimaries(dir, confirmed, () => false, owner)
      await expect(recover()).rejects.toBeInstanceOf(RetiredMacPrimaryBlockedError)
      await expect(recover({ ...approved, launchNonce: 'other' })).rejects.toBeInstanceOf(
        RetiredMacPrimaryBlockedError
      )
      await expect(recover({ ...approved, startedAtMs: start + 60_000 })).rejects.toBeInstanceOf(
        RetiredMacPrimaryBlockedError
      )
      const result = await recover(approved)
      expect(result.preserved).toEqual(confirmed)
      standby = 'unverifiable'
      await expect(result.releaseStandby?.()).rejects.toBeInstanceOf(RetiredMacPrimaryBlockedError)
      standby = 'not running'
      await result.releaseStandby?.()
      expect(standby).toBe('missing')
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  }
)
