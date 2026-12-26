import type * as FsPromises from 'node:fs/promises'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { captureLoginShellEnvironment } from './login-shell-environment'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof FsPromises>()
  return { ...original, stat: vi.fn(original.stat) }
})

afterEach(() => {
  vi.useRealTimers()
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

it.skipIf(process.platform === 'win32')(
  'keeps the settings of a profile that takes 12 seconds to load',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-slow-profile-'))
    const shell = join(dir, 'login-shell')
    const loaded = join(dir, 'profile-loaded')
    writeFileSync(
      shell,
      `#!/bin/sh\nuntil [ -e '${loaded}' ]; do sleep 0.05; done\nexport HTTPS_PROXY=http://proxy.example:8080\nexec /bin/sh -c "$2"\n`
    )
    chmodSync(shell, 0o755)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const capture = captureLoginShellEnvironment({ shellOverride: shell })
      vi.advanceTimersByTime(12_000)
      writeFileSync(loaded, '')
      const { status, env } = await capture
      expect(status).toBe('captured')
      expect(env.HTTPS_PROXY).toBe('http://proxy.example:8080')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
