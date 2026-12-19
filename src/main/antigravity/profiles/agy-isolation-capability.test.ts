import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearAgyIsolationCapabilityCache,
  probeAgyIsolationCapability,
  type AgyProbeRunner
} from './agy-isolation-capability'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'agy-cap-test-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.restoreAllMocks()
  clearAgyIsolationCapabilityCache()
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', timedOut: false, signal: null })
const fail = (stderr: string) => ({ code: 2, stdout: '', stderr, timedOut: false, signal: null })

describe('probeAgyIsolationCapability', () => {
  it('returns missing-binary when command does not exist', async () => {
    expect(await probeAgyIsolationCapability({ command: '/nonexistent/agy-bin-xyz' })).toEqual({
      status: 'missing-binary',
      binaryPath: null,
      version: null,
      supportsUnified: false
    })
  })

  it('resolves bare agy on POSIX PATH and bare agy.exe on Windows PATH', async () => {
    const dir = await makeTemp()
    const posixBin = join(dir, 'agy')
    const winBin = join(dir, 'agy.exe')
    await fs.writeFile(posixBin, 'stub')
    await fs.writeFile(winBin, 'stub')
    const runner: AgyProbeRunner = async () => ok('1.6.1\n')

    const posixRes = await probeAgyIsolationCapability({
      command: 'agy',
      env: { PATH: dir },
      platform: 'linux',
      runProbe: runner
    })
    expect(posixRes).toMatchObject({ status: 'supported', version: '1.6.1', supportsUnified: true })
    expect(posixRes.binaryPath).toBe(await fs.realpath(posixBin))

    const winRes = await probeAgyIsolationCapability({
      command: 'agy.exe',
      env: { PATH: dir },
      platform: 'win32',
      runProbe: runner
    })
    expect(winRes).toMatchObject({ status: 'supported', version: '1.6.1', supportsUnified: true })
    expect(winRes.binaryPath).toBe(await fs.realpath(winBin))
  })

  it('fails closed on agy < 1.5.16 and on rejected --gemini_dir, and isolates probe env', async () => {
    const dir = await makeTemp()
    const bin = join(dir, 'agy')
    await fs.writeFile(bin, 'stub')
    const capturedEnvs: NodeJS.ProcessEnv[] = []
    const makeRunner =
      (flagged: ReturnType<typeof ok>, versionOnly?: ReturnType<typeof ok>): AgyProbeRunner =>
      async (spec) => {
        capturedEnvs.push(spec.env ?? {})
        return spec.args?.includes('--gemini_dir') ? flagged : (versionOnly ?? flagged)
      }

    expect(
      await probeAgyIsolationCapability({
        command: bin,
        runProbe: makeRunner(fail('unknown flag'), ok('1.5.15\n'))
      })
    ).toMatchObject({
      status: 'unsupported-version',
      version: '1.5.15',
      supportsUnified: false
    })
    expect(
      await probeAgyIsolationCapability({
        command: bin,
        runProbe: makeRunner(fail('flags provided but not defined: -gemini_dir'), ok('1.6.0\n'))
      })
    ).toMatchObject({
      status: 'unsupported-flag',
      version: '1.6.0',
      supportsUnified: false
    })
    expect(
      await probeAgyIsolationCapability({ command: bin, runProbe: makeRunner(ok('1.5.20\n')) })
    ).toMatchObject({
      status: 'supported',
      version: '1.5.20',
      supportsUnified: false
    })
    expect(
      await probeAgyIsolationCapability({ command: bin, runProbe: makeRunner(ok('1.6.1\n')) })
    ).toMatchObject({
      status: 'supported',
      version: '1.6.1',
      supportsUnified: true
    })
    for (const env of capturedEnvs) {
      expect(env.DBUS_SESSION_BUS_ADDRESS).toBe('none:')
      expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
      expect(env.HOME).not.toBe(process.env.HOME)
      expect(env.HOME).toContain('orca-agy-cap-')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'caches by resolved binary path and mtime, evicts transient mkdtemp failures, and isolates caller aborts',
    async () => {
      const dir = await makeTemp()
      const [bin, counter] = [join(dir, 'agy'), join(dir, 'count')]
      await fs.writeFile(bin, `#!/bin/sh\necho x >> "${counter}"\necho "1.6.1"\n`, { mode: 0o755 })
      await fs.chmod(bin, 0o755)

      // Transient mkdtemp failure must NOT poison the cache for a subsequent retry.
      await expect(
        probeAgyIsolationCapability({
          command: bin,
          createTempDir: async () => {
            throw new Error('transient EMFILE')
          }
        })
      ).rejects.toThrow(/EMFILE/)

      // Concurrent caller abort must not cancel another waiter's shared cached probe.
      const abortCtrl = new AbortController()
      const pAbort = probeAgyIsolationCapability({ command: bin, signal: abortCtrl.signal })
      const pHealthy = probeAgyIsolationCapability({ command: bin })
      abortCtrl.abort()
      const [abortedRes, healthyRes] = await Promise.all([pAbort, pHealthy])
      expect(abortedRes.status).toBe('unsupported-flag')
      expect(healthyRes.status).toBe('supported')
      expect(await probeAgyIsolationCapability({ command: bin })).toEqual(healthyRes)
      expect((await fs.readFile(counter, 'utf8')).trim().split('\n')).toHaveLength(1)

      const future = new Date(Date.now() + 10_000)
      await fs.utimes(bin, future, future)
      expect((await probeAgyIsolationCapability({ command: bin })).status).toBe('supported')
      expect((await fs.readFile(counter, 'utf8')).trim().split('\n')).toHaveLength(2)
    }
  )
})
