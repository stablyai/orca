import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as probes from '../../git/command-runner/process-capture/windows-worker-probe'
import {
  resolveSelectedSshConfig,
  siteConfigMayRestrictHostKeys,
  supportsKnownHostsCommand
} from './ssh-g-config-resolution'

describe('selected SSH configuration', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('omits the provider override only for a client that explicitly rejects the option', async () => {
    const result = {
      code: 255,
      stdout: '',
      stderr: 'command-line: line 0: Bad configuration option: knownhostscommand',
      timedOut: false,
      signal: null
    }
    const session = new AbortController()
    const support = () => supportsKnownHostsCommand('fixture', session.signal)
    const run = vi.spyOn(probes, 'runReadOnlyProbe').mockResolvedValue(result)
    await expect(support()).resolves.toBe(false)
    run.mockResolvedValueOnce({ ...result, code: 0, stdout: 'hostname localhost', stderr: '' })
    await expect(support()).resolves.toBe(true)
    for (const failure of [
      { timedOut: true },
      { stderrTruncated: true },
      { outputTruncated: true },
      { code: null },
      { stderr: '' }
    ]) {
      run.mockResolvedValueOnce({ ...result, ...failure })
      await expect(support()).rejects.toThrow('Host key verification failed')
    }
    run.mockImplementationOnce(async () => {
      session.abort()
      return result
    })
    await expect(support()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('allows a queued Windows launch without accepting a late, incomplete or cancelled result', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const deadline = new AbortController()
      setTimeout(() => deadline.abort(), ms)
      return deadline.signal
    })
    const session = new AbortController()
    const result = {
      code: 0,
      stdout: 'hostname fixture\nstricthostkeychecking true\nknownhostscommand fixture-provider %H',
      stderr: '',
      timedOut: false,
      signal: null
    }
    const resolve = (platform: NodeJS.Platform) =>
      resolveSelectedSshConfig(['-G', '--', 'fixture'], session.signal, 'fixture-ssh', platform)
    const run = vi.spyOn(probes, 'runReadOnlyProbe').mockImplementation(async () => {
      vi.advanceTimersByTime(6_000)
      return result
    })
    expect((await resolve('win32'))?.knownHostsCommand).toBe('fixture-provider %H')
    expect(await resolve('linux')).toBeNull()
    run.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(61_000)
      return result
    })
    expect(await resolve('win32')).toBeNull()
    run.mockResolvedValueOnce({ ...result, timedOut: true })
    expect(await resolve('win32')).toBeNull()
    run.mockResolvedValueOnce({ ...result, stdoutTruncated: true })
    expect(await resolve('win32')).toBeNull()
    run.mockImplementationOnce(async () => {
      session.abort()
      return result
    })
    expect(await resolve('win32')).toBeNull()
  })
})

describe('siteConfigMayRestrictHostKeys', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('follows OpenSSH Include= and Include =/path directives when checking host-key policy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-site-include-'))
    tempDirs.push(dir)

    const strictConf = join(dir, 'strict.conf')
    const emptyConf = join(dir, 'empty.conf')
    const eqMain = join(dir, 'main-eq.conf')
    const spacedEqMain = join(dir, 'main-spaced-eq.conf')
    const emptyMain = join(dir, 'main-empty.conf')

    await writeFile(strictConf, 'StrictHostKeyChecking yes\n')
    await writeFile(emptyConf, 'ServerAliveInterval 30\n')
    await writeFile(eqMain, `Include=${strictConf}\n`)
    await writeFile(spacedEqMain, `Include =${strictConf}\n`)
    await writeFile(emptyMain, `Include=${emptyConf}\n`)

    expect(await siteConfigMayRestrictHostKeys([eqMain])).toBe(true)
    expect(await siteConfigMayRestrictHostKeys([spacedEqMain])).toBe(true)
    expect(await siteConfigMayRestrictHostKeys([emptyMain])).toBe(false)
  })
})
