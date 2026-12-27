import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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

it.runIf(process.platform !== 'win32')(
  'captures the environment while a program the profile started still holds the output pipe',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-login-shell-'))
    let pid = Number.NaN
    try {
      // The program writes to the pipe after the capture, so closing the pipe would end it.
      await writeFile(
        join(home, '.bash_profile'),
        '(trap "" HUP; sleep 1; echo late; echo alive > "$HOME/alive"; exec sleep 30) &\n' +
          'echo $! > "$HOME/pid"\nexport FROM_PROFILE=yes\n'
      )
      const result = await captureLoginShellEnvironment({
        shellOverride: '/bin/bash',
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        timeoutMs: 10_000
      })
      pid = Number(await readFile(join(home, 'pid'), 'utf8'))

      expect(result.status).toBe('captured')
      expect(result.env.FROM_PROFILE).toBe('yes')
      await vi.waitFor(
        async () => expect(await readFile(join(home, 'alive'), 'utf8')).toBe('alive\n'),
        {
          timeout: 5_000
        }
      )
      expect(() => process.kill(pid, 0)).not.toThrow()
    } finally {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Already gone, or never started.
      }
      await rm(home, { recursive: true, force: true })
    }
  },
  20_000
)

it.runIf(process.platform !== 'win32')(
  'rejects output that ends before the end marker instead of using part of the variables',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-login-shell-'))
    try {
      const shell = join(home, 'cut-shell')
      await writeFile(
        shell,
        "#!/bin/sh\nprintf '\\0__ORCA_LOGIN_SHELL_ENV_START__\\0A=1\\0B=2'\n",
        {
          mode: 0o755
        }
      )
      const env = { HOME: home, PATH: '/usr/bin:/bin' }
      expect(await captureLoginShellEnvironment({ shellOverride: shell, env })).toEqual({
        status: 'fallback',
        env
      })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
