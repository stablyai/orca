import { execFileSync } from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureHostShellEnvironment,
  hostShellEnvironment,
  refreshHostAgentBaseEnvironmentAfterMiss
} from '../runtime/agent-session/environment/structured-agent-shell-environment'
import { captureLoginShellEnvironment } from './login-shell-environment'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof FsPromises>()
  return { ...original, stat: vi.fn(original.stat) }
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('drops only a missing drive-letter SSL_CERT_FILE from a Windows capture', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const presentFile = await stat(import.meta.filename)
  vi.mocked(stat).mockImplementation(async (path) => {
    if (String(path).includes('present')) {
      return presentFile
    }
    const code = String(path).includes('denied') ? 'EACCES' : 'ENOENT'
    throw Object.assign(new Error(code), { code })
  })
  const capture = async (captured: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> => {
    const result = await captureLoginShellEnvironment({
      shellOverride: `C:\\shells\\${Object.values(captured).join()}\\bash.exe`,
      spawner: async () => ({ KEPT: 'yes', ...captured })
    })
    return result.env
  }

  expect(await capture({ SSL_CERT_FILE: 'C:/conda/ssl/cacert.pem' })).toEqual({ KEPT: 'yes' })
  expect(await capture({ ssl_cert_file: 'd:\\conda\\ssl\\cacert.pem' })).toEqual({ KEPT: 'yes' })
  for (const kept of [
    'C:\\present\\ca.pem',
    'C:\\denied\\ca.pem',
    '\\\\share\\ca.pem',
    '//share/ca.pem',
    'ssl/ca.pem'
  ]) {
    expect(await capture({ SSL_CERT_FILE: kept })).toEqual({ KEPT: 'yes', SSL_CERT_FILE: kept })
  }
})

describe.skipIf(process.platform === 'win32')('slow and hung shell profiles', () => {
  let dir: string
  let shell: string

  /** A shell whose profile waits for `loaded`; every start adds a line to `starts`. */
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-slow-profile-'))
    shell = join(dir, 'login-shell')
    writeFileSync(join(dir, 'starts'), '')
    writeFileSync(
      shell,
      `#!/bin/sh\necho >> '${dir}/starts'\nuntil [ -e '${dir}/loaded' ]; do sleep 0.05; done\nexport HTTPS_PROXY=http://proxy.example:8080\nexec /bin/sh -c "$2"\n`
    )
    chmodSync(shell, 0o755)
    vi.stubEnv('SHELL', shell)
    vi.stubEnv('HTTPS_PROXY', 'http://launch.example:8080')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  const starts = (): number => readFileSync(join(dir, 'starts'), 'utf8').length
  const started = (count: number): Promise<void> =>
    vi.waitFor(() => expect(starts()).toBe(count), { timeout: 5000 })

  it('uses the settings of a 7 second profile and does not rerun it at once', async () => {
    const first = hostShellEnvironment()
    await started(1)
    vi.advanceTimersByTime(7000)
    writeFileSync(join(dir, 'loaded'), '')
    expect((await first).HTTPS_PROXY).toBe('http://proxy.example:8080')

    vi.advanceTimersByTime(5000)
    await hostShellEnvironment()
    // Long enough for a second shell to leave its line.
    execFileSync('/bin/sleep', ['0.3'])
    expect(starts()).toBe(1)
  })

  it('answers within the 15 seconds a paired computer waits, and waits for a hung shell once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const chat = hostShellEnvironment()
    await started(1)
    vi.advanceTimersByTime(10_000)
    expect((await chat).HTTPS_PROXY).toBe('http://launch.example:8080')

    // The next chats, one of them after its agent was not found: no wait and no new shell.
    vi.advanceTimersByTime(30_000)
    await hostShellEnvironment()
    await refreshHostAgentBaseEnvironmentAfterMiss(Date.now())
    expect(starts()).toBe(1)

    // The person fixed the profile and pressed Refresh, which must not wait out that minute.
    writeFileSync(join(dir, 'loaded'), '')
    await captureHostShellEnvironment()
    expect((await hostShellEnvironment()).HTTPS_PROXY).toBe('http://proxy.example:8080')
  })
})
