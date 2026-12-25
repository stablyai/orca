import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as TimersPromises from 'node:timers/promises'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { setStagedBunAotHelperResolver } from '../../../../shared/runtime/desktop-bun-aot-runtime'
import * as adoption from '../../launch/daemon-endpoint-adoption'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import * as macBundle from './macos-daemon-bundle'
import * as jitCopy from './macos-daemon-jit-copy'
import * as launchJob from './macos-daemon-launch-job'
import { pickStagedMacDaemonLabelSuffix, releaseMacDaemonJob } from './macos-daemon-job-state'
import { launchMacDaemonFromStableBundle } from './macos-stable-daemon-launch'

const NEVER_RUN = '\tstate = not running\n\truns = 0\n\tlast exit code = (never exited)\n'
const EXITED = '\tstate = not running\n\truns = 2\n\tlast exit code = 78\n'
const RUNNING = '\tstate = running\n\tpid = 4242\n'
const SPAWNING = '\tstate = xpcproxy\n\truns = 1\n'
const SERVICE = 'gui/501/com.example.fake-daemon'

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

/** Report each state in turn, then the last one until bootout. */
function printStates(...states: string[]): void {
  launchd.print = () => {
    if (callsTo('bootout').length > 0) {
      return null
    }
    return (states.length > 1 ? states.shift() : states[0]) ?? null
  }
}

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

describe('releasing a launchd label without a caller wait', () => {
  it('boots out a never-run job only after it stays never-run for two seconds', async () => {
    printStates(NEVER_RUN)
    const startedAt = Date.now()
    await expect(releaseMacDaemonJob(SERVICE)).resolves.toBe(true)
    expect(callsTo('bootout')).toEqual([['bootout', SERVICE]])
    expect(Date.now() - startedAt).toBe(2_000)
  })

  it.each([
    ['running', RUNNING],
    ['mid-spawn', SPAWNING],
    ['unreadable', '']
  ])('never boots out a never-run job that becomes %s', async (_name, next) => {
    printStates(NEVER_RUN, NEVER_RUN, next)
    await expect(releaseMacDaemonJob(SERVICE)).resolves.toBe(false)
    expect(callsTo('bootout')).toEqual([])
  })

  it('boots out an exited job without waiting', async () => {
    printStates(EXITED)
    const startedAt = Date.now()
    await expect(releaseMacDaemonJob(SERVICE)).resolves.toBe(true)
    expect(callsTo('bootout')).toEqual([['bootout', SERVICE]])
    expect(Date.now() - startedAt).toBe(0)
  })
})

describe('on macOS', () => {
  beforeEach(() => {
    vi.stubGlobal('process', {
      ...process,
      platform: 'darwin',
      getuid: () => 501,
      getSystemVersion: () => '26.0'
    })
  })

  it.each([
    ['standby when only it never ran', RUNNING, NEVER_RUN, { suffix: 'primary-ho' }],
    ['primary when neither ran', NEVER_RUN, NEVER_RUN, { suffix: undefined }],
    ['an exited standby over a never-run primary', NEVER_RUN, EXITED, { suffix: 'primary-ho' }],
    ['nothing when both run', RUNNING, RUNNING, null]
  ])('staged handover picks %s', async (_name, primary, standby, expected) => {
    launchd.print = (service) => (service.endsWith('.primary-ho') ? standby : primary)
    await expect(pickStagedMacDaemonLabelSuffix('/fake/user-data', 75)).resolves.toEqual(expected)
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

    it('starts a never-run job with one plain kickstart', async () => {
      const kicked = () => callsTo('kickstart').length > 0
      const result = await launch(() => (kicked() ? RUNNING : NEVER_RUN), kicked)
      expect(result.kind).toBe('launched')
      expect(callsTo('kickstart')).toEqual([['kickstart', callsTo('print')[0][1]]])
      expect(callsTo('bootout')).toEqual([])
    })

    it('kickstarts once, then frees the label and falls back when the job never runs', async () => {
      const startedAt = Date.now()
      const result = await launch(
        () => NEVER_RUN,
        () => false
      )
      expect(result).toEqual({ kind: 'fallback', reason: 'deadline' })
      expect(callsTo('kickstart')).toHaveLength(1)
      expect(callsTo('bootout')).toHaveLength(1)
      expect(Date.now() - startedAt).toBe(15_000)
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
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => (killed = true))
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
      expect(kill.mock.calls).toEqual([[4242, 'SIGKILL']])
      await expect(readFile(getDaemonPidPath(directory))).rejects.toThrow('ENOENT')
      expect(callsTo('bootout')).toHaveLength(1)
      expect(callsTo('bootstrap')).toHaveLength(2)
      expect(nodeOwner.launchNonce).not.toBe(owner.launchNonce)
      expect(60_000 - (Date.now() - startedAt)).toBeGreaterThanOrEqual(25_000)
    })
  })
})
