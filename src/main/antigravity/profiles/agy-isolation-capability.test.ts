import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveAndFingerprintAgyBinary } from './agy-isolation-binary'
import {
  AGY_PROBE_TRANSIENT_FAILURE_TTL_MS,
  clearAgyIsolationCapabilityCache,
  parseAgyVersionOutput,
  probeAgyIsolationCapability,
  type AgyProbeRunner
} from './agy-isolation-capability'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'agy-cap-test-'))
  dirs.push(dir)
  return dir
}
const writeExec = async (filePath: string, body: string) => {
  await fs.writeFile(filePath, body, { mode: 0o755 })
  if (process.platform !== 'win32') {
    await fs.chmod(filePath, 0o755)
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  clearAgyIsolationCapabilityCache()
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

const ACP_HELP = 'Usage: agy acp [flags]\n  --app-data-dir path\n  --gemini-dir path\n'
const ok = (stdout: string, extra: Partial<Awaited<ReturnType<AgyProbeRunner>>> = {}) => ({
  code: 0,
  stdout,
  stderr: '',
  timedOut: false,
  signal: null,
  ...extra
})
const fail = (stderr: string) => ({ code: 2, stdout: '', stderr, timedOut: false, signal: null })
const healthyRunner =
  (versionOut: string, acpRes = ok(ACP_HELP)): AgyProbeRunner =>
  async (spec) =>
    spec.args?.[0] === 'acp' ? acpRes : ok(versionOut)

describe('probeAgyIsolationCapability', () => {
  it('returns missing-binary when command does not exist or is relative', async () => {
    expect(await probeAgyIsolationCapability({ command: '/nonexistent/agy-bin-xyz' })).toEqual({
      status: 'missing-binary',
      binaryPath: null,
      version: null,
      supportsUnified: false
    })
    expect(await probeAgyIsolationCapability({ command: './agy' })).toMatchObject({
      status: 'missing-binary',
      binaryPath: null
    })
  })

  it.skipIf(process.platform === 'win32')(
    'ignores relative PATH entries and non-executables on POSIX',
    async () => {
      const [badDir, goodDir] = await Promise.all([makeTemp(), makeTemp()])
      await fs.writeFile(join(badDir, 'agy'), 'not-exec', { mode: 0o644 })
      await fs.chmod(join(badDir, 'agy'), 0o644)
      const posixBin = join(goodDir, 'agy')
      await writeExec(posixBin, 'stub')

      const posixRes = await probeAgyIsolationCapability({
        command: 'agy',
        env: { PATH: `.:./bin:${badDir}:${goodDir}` },
        platform: 'linux',
        runProbe: healthyRunner('1.6.1\n')
      })
      expect(posixRes).toMatchObject({
        status: 'supported',
        version: '1.6.1',
        supportsUnified: true,
        binaryPath: await fs.realpath(posixBin)
      })
    }
  )

  it('resolves Windows PATHEXT and fingerprints .cmd shims', async () => {
    const winDir = await makeTemp()
    const [winCmd, winExe] = [join(winDir, 'agy.cmd'), join(winDir, 'agy.exe')]
    await fs.writeFile(winCmd, '@echo off\r\n"%~dp0\\agy.exe" %*\r\n')
    await fs.writeFile(winExe, 'exe-v1')

    const winEnv = { PATH: `.;${winDir}`, PATHEXT: '.CMD;.EXE' }
    const winRes = await probeAgyIsolationCapability({
      command: 'agy',
      env: winEnv,
      platform: 'win32',
      runProbe: healthyRunner('1.6.1\n')
    })
    expect(winRes).toMatchObject({
      status: 'supported',
      version: '1.6.1',
      supportsUnified: true,
      binaryPath: await fs.realpath(winCmd)
    })

    // Equal-size/mtime target replacement changes agy.cmd's fingerprint; opaque .cmd is non-cacheable.
    const fp1 = await resolveAndFingerprintAgyBinary('agy', winEnv, 'win32')
    const oldStat = await fs.stat(winExe)
    await fs.writeFile(winExe, 'exe-v2')
    await fs.utimes(winExe, oldStat.atime, oldStat.mtime)
    const fp2 = await resolveAndFingerprintAgyBinary('agy', winEnv, 'win32')
    expect(fp1?.cacheable).toBe(true)
    expect(fp2?.identity).not.toBe(fp1?.identity)
    await fs.writeFile(winCmd, '@echo off\r\ncall custom-agy.exe %*\r\n')
    expect((await resolveAndFingerprintAgyBinary('agy', winEnv, 'win32'))?.cacheable).toBe(false)
  })

  it('probes ACP flags, enforces strict version parsing, isolates env, and uses terminationBarrier', async () => {
    const bin = join(await makeTemp(), process.platform === 'win32' ? 'agy.exe' : 'agy')
    await writeExec(bin, 'stub')
    const specs: Parameters<AgyProbeRunner>[0][] = []
    const makeRunner =
      (
        flagged: ReturnType<typeof ok>,
        opts?: { versionOnly?: ReturnType<typeof ok>; acp?: ReturnType<typeof ok> }
      ): AgyProbeRunner =>
      async (spec) => {
        specs.push(spec)
        if (spec.args?.[0] === 'acp') {
          return opts?.acp ?? ok(ACP_HELP)
        }
        return spec.args?.includes('--gemini_dir') ? flagged : (opts?.versionOnly ?? flagged)
      }

    // Top-level 1.6.1 + ACP rejection or dumb wrapper printing 1.6.1 -> unsupported-flag.
    for (const acp of [fail('unknown flag: --gemini-dir'), ok('1.6.1\n')]) {
      expect(
        await probeAgyIsolationCapability({
          command: bin,
          runProbe: makeRunner(ok('1.6.1\n'), { acp })
        })
      ).toMatchObject({ status: 'unsupported-flag', version: '1.6.1', supportsUnified: false })
    }
    expect(
      await probeAgyIsolationCapability({
        command: bin,
        runProbe: makeRunner(fail('unknown flag'), { versionOnly: ok('1.5.15\n') })
      })
    ).toMatchObject({ status: 'unsupported-version', version: '1.5.15', supportsUnified: false })
    expect(
      await probeAgyIsolationCapability({
        command: bin,
        runProbe: makeRunner(fail('unknown flag'), { versionOnly: ok('1.6.0\n') })
      })
    ).toMatchObject({ status: 'unsupported-flag', version: '1.6.0', supportsUnified: false })
    expect(
      await probeAgyIsolationCapability({
        command: bin,
        runProbe: makeRunner({ ...ok(''), stderr: 'agy 1.5.20\n' })
      })
    ).toMatchObject({ status: 'supported', version: '1.5.20', supportsUnified: false })
    expect(
      await probeAgyIsolationCapability({ command: bin, runProbe: makeRunner(ok('1.6.1+build\n')) })
    ).toMatchObject({ status: 'supported', version: '1.6.1+build', supportsUnified: true })

    for (const bad of [
      ok(`${' '.repeat(16378)}1.5.16`),
      ok('1.5.16\n', { stdoutTruncated: true, outputTruncated: true }),
      ok('1.6.0 available\nagy 1.5.15\n'),
      ok('vv1.5.16\n'),
      ok('01.05.016\n'),
      ok('1.5.16-rc.1\n'),
      ok('1.6.1\n', { stderr: 'v1.5.15\n' }),
      ok('1.6.1\n', { stderr: 'agy 1.5.15\n' })
    ]) {
      expect(
        (await probeAgyIsolationCapability({ command: bin, runProbe: makeRunner(bad) })).status
      ).toBe('unsupported-version')
    }
    expect(
      ['1.6.0 available\nagy 1.5.15', 'vv1.5.16', '01.05.016', `${' '.repeat(16378)}1.5.16`].map(
        parseAgyVersionOutput
      )
    ).toEqual([null, null, null, null])

    for (const spec of specs) {
      expect(spec.terminationBarrier).toBe(true)
      expect(spec.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
      expect(spec.env?.DBUS_SESSION_BUS_ADDRESS).toBe('none:')
      expect(spec.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
      expect(spec.env?.HOME).toContain('orca-agy-cap-')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'invalidates cache on equal-size/mtime shim-target changes and bounds transient failure retries',
    async () => {
      const dir = await makeTemp()
      const [wrapper, target, counter] = [
        join(dir, 'agy'),
        join(dir, 'agy-real'),
        join(dir, 'count')
      ]
      const makeTarget = (ver: string) =>
        `#!/bin/sh\necho x >> "${counter}"\nif [ "$1" = "acp" ]; then echo "--gemini-dir --app-data-dir"; else echo "${ver}"; fi\n`
      await writeExec(target, makeTarget('1.6.1'))
      await writeExec(wrapper, `#!/bin/sh\nexec "${target}" "$@"\n`)

      await expect(
        probeAgyIsolationCapability({
          command: wrapper,
          createTempDir: async () => {
            throw new Error('transient EMFILE')
          }
        })
      ).rejects.toThrow(/EMFILE/)

      const abortCtrl = new AbortController()
      const pAbort = probeAgyIsolationCapability({ command: wrapper, signal: abortCtrl.signal })
      const pHealthy = probeAgyIsolationCapability({ command: wrapper })
      abortCtrl.abort()
      const [abortedRes, healthyRes] = await Promise.all([pAbort, pHealthy])
      expect(abortedRes.status).toBe('unsupported-flag')
      expect(healthyRes).toMatchObject({ status: 'supported', version: '1.6.1' })
      expect(await probeAgyIsolationCapability({ command: wrapper })).toEqual(healthyRes)
      expect((await fs.readFile(counter, 'utf8')).trim().split('\n')).toHaveLength(2)

      // Replacing target with equal-size & preserved mtime invalidates the unchanged wrapper cache.
      const oldStat = await fs.stat(target)
      await writeExec(target, makeTarget('1.5.5'))
      await fs.utimes(target, oldStat.atime, oldStat.mtime)
      expect(await probeAgyIsolationCapability({ command: wrapper })).toMatchObject({
        status: 'unsupported-version',
        version: '1.5.5'
      })

      // Unresolved POSIX wrappers and oversized scripts never retain long-lived cache entries.
      const [dynWrapper, bigScript] = [join(dir, 'agy-dyn'), join(dir, 'agy-big')]
      await writeExec(target, makeTarget('1.6.1'))
      await writeExec(dynWrapper, '#!/bin/sh\nDIR=$(dirname "$0")\nexec "$DIR/agy-real" "$@"\n')
      await writeExec(bigScript, `#!/bin/sh\n#${'x'.repeat(66 * 1024)}\nexec "${target}" "$@"\n`)
      expect(
        (await resolveAndFingerprintAgyBinary(bigScript, process.env, 'linux'))?.cacheable
      ).toBe(false)
      expect(await probeAgyIsolationCapability({ command: dynWrapper })).toMatchObject({
        status: 'supported',
        version: '1.6.1'
      })
      await writeExec(target, makeTarget('1.5.15'))
      expect(await probeAgyIsolationCapability({ command: dynWrapper })).toMatchObject({
        status: 'unsupported-version',
        version: '1.5.15'
      })

      let clock = 1_000
      const [failBin, failCount] = [join(dir, 'agy-sig'), join(dir, 'fail-count')]
      await writeExec(failBin, `#!/bin/sh\necho x >> "${failCount}"\nkill -TERM $$\n`)
      expect(
        (await probeAgyIsolationCapability({ command: failBin, now: () => clock })).status
      ).toBe('unsupported-flag')
      expect(
        (await probeAgyIsolationCapability({ command: failBin, now: () => clock + 5_000 })).status
      ).toBe('unsupported-flag')
      expect((await fs.readFile(failCount, 'utf8')).trim().split('\n')).toHaveLength(1)
      clock += AGY_PROBE_TRANSIENT_FAILURE_TTL_MS + 1
      expect(
        (await probeAgyIsolationCapability({ command: failBin, now: () => clock })).status
      ).toBe('unsupported-flag')
      expect((await fs.readFile(failCount, 'utf8')).trim().split('\n')).toHaveLength(2)
    }
  )
})
