import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  captureLoginShellEnvironment,
  loginShellEnvironmentRevision
} from './login-shell-environment'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof FsPromises>()
  return { ...original, stat: vi.fn(original.stat) }
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('keeps the revision across shell bookkeeping and failed refreshes, then notices a removed key', async () => {
  const shell = { shellOverride: 'revision-shell', env: {} }
  const refresh = (env: NodeJS.ProcessEnv | null) =>
    captureLoginShellEnvironment({
      ...shell,
      startedAfter: Infinity,
      spawner: async () => env
    })
  await refresh({ PATH: '/bin', ACCOUNT: '', SHLVL: '1' })
  const revision = loginShellEnvironmentRevision()
  await refresh({ PATH: '/bin', ACCOUNT: '', SHLVL: '2', _: 'env' })
  expect(loginShellEnvironmentRevision()).toBe(revision)
  expect((await refresh(null)).status).toBe('fallback')
  expect(loginShellEnvironmentRevision()).toBe(revision)
  await refresh({ PATH: '/bin' })
  expect(loginShellEnvironmentRevision()).toBe(revision + 1)

  const shellSession = (id: string) => ({
    FNM_MULTISHELL_PATH: `/fnm/${id}`,
    PATH: `/mise/bin:/fnm/${id}/bin:/bin`,
    __MISE_ORIG_PATH: `/fnm/${id}/bin:/bin`,
    SSH_AUTH_SOCK: `/agent/${id}`,
    SSH_AGENT_PID: id
  })
  await refresh(shellSession('1'))
  const before = loginShellEnvironmentRevision()
  await refresh(shellSession('2'))
  expect(loginShellEnvironmentRevision()).toBe(before)
  expect((await captureLoginShellEnvironment({ ...shell, cachedOnly: true })).env).toEqual(
    shellSession('2')
  )
  await refresh({ ...shellSession('3'), PATH: '/new:/mise/bin:/fnm/3/bin:/bin' })
  expect(loginShellEnvironmentRevision()).toBe(before + 1)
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
  'answers while a profile program holds the pipe, and ends that program only at the time limit',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-login-shell-'))
    const started = performance.now()
    let pid = 0
    const alive = (): boolean => {
      try {
        return pid > 0 && process.kill(pid, 0)
      } catch {
        return false
      }
    }
    try {
      // It writes after the capture, which would end it if the pipe were closed.
      await writeFile(
        join(home, '.bash_profile'),
        '(sleep 0.5; echo late; echo ok > "$HOME/wrote"; exec sleep 6) &\n' +
          'echo $! > "$HOME/pid"\nexport FROM_PROFILE=yes\n'
      )
      const result = await captureLoginShellEnvironment({
        shellOverride: '/bin/bash',
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        timeoutMs: 3_000
      })
      const answeredAfter = performance.now() - started
      pid = Number(await readFile(join(home, 'pid'), 'utf8'))
      expect(result.status).toBe('captured')
      expect(result.env.FROM_PROFILE).toBe('yes')
      expect(answeredAfter).toBeLessThan(3_000)

      await vi.waitFor(async () => {
        expect(await readFile(join(home, 'wrote'), 'utf8')).toBe('ok\n')
      })
      expect(alive()).toBe(true)
      await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 4_000 })
      expect(performance.now() - started).toBeLessThan(5_500)
    } finally {
      if (alive()) {
        process.kill(pid, 'SIGKILL')
      }
      await rm(home, { recursive: true, force: true })
    }
  },
  10_000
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
