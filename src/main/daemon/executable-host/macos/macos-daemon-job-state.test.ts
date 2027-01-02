import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as TimersPromises from 'node:timers/promises'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { setStagedBunAotHelperResolver } from '#shared/runtime/desktop-bun-aot-runtime'
import * as adoption from '../../launch/daemon-endpoint-adoption'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import * as codeIdentity from './daemon-mac-code-identity'
import * as macBundle from './macos-daemon-bundle'
import * as jitCopy from './macos-daemon-jit-copy'
import * as launchJob from './macos-daemon-launch-job'
import { launchMacDaemonFromStableBundle } from './macos-stable-daemon-launch'
const EXITED = '\tstate = not running\n\truns = 2\n\tlast exit code = 78\n'
const RUNNING = '\tstate = running\n\tpid = 4242\n'

const launchd = vi.hoisted(() => {
  const calls: string[][] = []
  return { calls, print: (_service: string): string | null => null }
})

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async ({ program, args }: { program: string; args: string[] }) => {
    const result = { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    if (program !== '/bin/launchctl') {
      return result
    }
    launchd.calls.push(args)
    if (args[0] !== 'print') {
      return result
    }
    const stdout = launchd.print(args[1])
    return stdout === null
      ? { ...result, code: 113, stderr: 'Could not find service' }
      : { ...result, stdout }
  }
}))

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof TimersPromises>()),
  setTimeout: async (ms: number) => {
    vi.setSystemTime(Date.now() + ms)
  }
}))

const callsTo = (verb: string) => launchd.calls.filter(([name]) => name === verb)

beforeEach(() => {
  launchd.calls = []
  vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setStagedBunAotHelperResolver(null)
})

describe('on macOS', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'process',
      Object.create(process, {
        platform: { value: 'darwin' },
        getuid: { value: () => 501 },
        getSystemVersion: { value: () => '26.0' }
      })
    )
  })

  it('finds the parked app enclosing the running desktop core after an update', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ShipIt-'))
    const app = join(root, 'Orca.app')
    try {
      await mkdir(app)
      vi.stubGlobal('process', Object.create(process, { type: { value: 'utility' } }))
      vi.spyOn(codeIdentity, 'inspectMacProcessCodeIdentity').mockResolvedValue({
        identity: 'parked',
        executablePath: join(app, 'Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper')
      })
      await expect(macBundle.resolveRunningMacAppBundle()).resolves.toBe(await realpath(app))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  describe('launching', () => {
    const owner = { pid: 4242, startedAtMs: 1_700_000_000_000, launchNonce: 'launch' }
    let directory: string

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), 'orca-launchd-'))
      installFakeAppEnvironment({ isPackaged: () => true })
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.spyOn(macBundle, 'materializeMacDaemonBundle').mockResolvedValue({
        runtime: 'node',
        directory,
        execPath: join(directory, 'host'),
        requiredPath: join(directory, 'daemon-entry.js'),
        entryArgs: [join(directory, 'daemon-entry.js')]
      })
      vi.spyOn(adoption, 'holdDaemonAdoptionLease').mockImplementation(async (handle) =>
        typeof handle === 'function' ? handle(owner) : handle
      )
      vi.spyOn(DaemonClient.prototype, 'getDaemonIdentity').mockReturnValue(owner)
    })

    afterEach(() => rm(directory, { recursive: true, force: true }))

    /** Launch into an empty slot whose job then reports `state()`. */
    const launch = (state: () => string, connects: () => boolean) => {
      launchd.print = () =>
        callsTo('bootstrap').length > 0 && callsTo('bootout').length === 0 ? state() : null
      vi.spyOn(DaemonClient.prototype, 'ensureConnectedWithin').mockImplementation(async () => {
        if (!connects()) {
          throw new Error('connect ENOENT')
        }
      })
      return launchMacDaemonFromStableBundle(
        {
          entryPath: 'daemon-entry.js',
          userDataPath: directory,
          runtimeDir: directory,
          socketPath: getDaemonSocketPath(directory),
          tokenPath: getDaemonTokenPath(directory),
          pidPath: getDaemonPidPath(directory),
          launchNonce: owner.launchNonce,
          macosLoginSessionWatch: true
        },
        Date.now() + 60_000
      )
    }

    it('waits for a slow running Node host instead of losing its terminals at the next quit', async () => {
      const readyAtMs = Date.now() + 40_000
      const result = await launch(
        () => RUNNING,
        () => Date.now() >= readyAtMs
      )

      expect(result.kind).toBe('launched')
      expect(callsTo('bootstrap')).toHaveLength(1)
      expect(callsTo('bootout')).toHaveLength(0)
    })

    it('kills a hung Bun job by its own nonce, then starts Node with a full startup budget', async () => {
      const runtimes: string[] = []
      setStagedBunAotHelperResolver(() => join(directory, 'host'))
      vi.spyOn(jitCopy, 'claimReadyMacDaemonJitCopy').mockResolvedValue({
        runtime: 'bun-jit',
        directory,
        execPath: join(directory, 'host'),
        requiredPath: directory,
        entryArgs: ['bun-jit']
      })
      vi.spyOn(macBundle, 'materializeMacDaemonBundle').mockResolvedValue({
        runtime: 'node',
        directory,
        execPath: join(directory, 'host'),
        requiredPath: directory,
        entryArgs: ['node']
      })
      let killed = false
      // Signal 0 only asks; a test that ran earlier in this worker may still be asking about its own group.
      const ask = process.kill.bind(process)
      const kill = vi
        .spyOn(process, 'kill')
        .mockImplementation((pid, signal) => (signal === 0 ? ask(pid, 0) : (killed = true)))
      let nodeOwner = { ...owner }
      vi.spyOn(DaemonClient.prototype, 'getDaemonIdentity').mockImplementation(() => nodeOwner)
      vi.spyOn(launchJob, 'buildMacDaemonLaunchJob').mockImplementation((options, bundle) => {
        runtimes.push(bundle.runtime)
        nodeOwner = { ...owner, launchNonce: options.launchNonce }
        return {}
      })
      const hungJob = `${RUNNING}\targuments = {\n${[
        '--socket',
        getDaemonSocketPath(directory),
        '--token',
        getDaemonTokenPath(directory),
        '--pid-record',
        getDaemonPidPath(directory),
        '--launch-nonce',
        owner.launchNonce,
        '--login-session-watch'
      ]
        .map((line) => `\t\t${line}\n`)
        .join('')}\t}\n`
      await writeFile(getDaemonPidPath(directory), JSON.stringify(owner))
      const startedAt = Date.now()
      const result = await launch(
        () => (killed ? EXITED : hungJob),
        () => killed
      )

      expect(result.kind).toBe('launched')
      expect(runtimes).toEqual(['bun-jit', 'node'])
      expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([[4242, 'SIGKILL']])
      await expect(readFile(getDaemonPidPath(directory))).rejects.toThrow('ENOENT')
      expect(callsTo('bootout')).toHaveLength(1)
      expect(callsTo('bootstrap')).toHaveLength(2)
      expect(nodeOwner.launchNonce).not.toBe(owner.launchNonce)
      expect(60_000 - (Date.now() - startedAt)).toBeGreaterThanOrEqual(25_000)
    })
  })
})
