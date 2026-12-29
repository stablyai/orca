import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcessMock, dpapiUnprotectMock } = vi.hoisted(() => ({
  runProcessMock: vi.fn(),
  dpapiUnprotectMock: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ runProcess: runProcessMock }))
vi.mock('../../../windows-dpapi/current-user-unprotect', () => ({
  unprotectWindowsDpapiCurrentUser: dpapiUnprotectMock
}))

import { detectInstalledBrowserByFamily } from './browser-cookie-detection'
import { getEncryptionKey } from './browser-cookie-key'

describe('Ego Lite cookie key lookup', () => {
  const realPlatform = process.platform
  let sandbox: string

  beforeEach(() => {
    sandbox = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-ego-key-')))
    vi.stubEnv('HOME', sandbox)
    vi.stubEnv('APPDATA', join(sandbox, 'AppData'))
    vi.stubEnv('LOCALAPPDATA', join(sandbox, 'LocalAppData'))
    vi.stubEnv('XDG_CONFIG_HOME', join(sandbox, '.config'))
    runProcessMock.mockReset()
    dpapiUnprotectMock.mockReset()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
    vi.unstubAllEnvs()
    rmSync(sandbox, { recursive: true, force: true })
  })

  it('looks up the lowercase ego safe storage keychain entry on macOS', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    const egoRoot = join(sandbox, 'Library', 'Application Support', 'Citro Labs', 'ego lite')
    mkdirSync(join(egoRoot, 'Default', 'Network'), { recursive: true })
    writeFileSync(join(egoRoot, 'Default', 'Network', 'Cookies'), '')

    const ego = await detectInstalledBrowserByFamily('ego-lite')
    expect(ego).not.toBeNull()

    runProcessMock.mockImplementation(
      async ({ program, args }: { program: string; args: readonly string[] }) => {
        if (
          program === 'security' &&
          args.length === 6 &&
          args[0] === 'find-generic-password' &&
          args[1] === '-s' &&
          args[2] === 'ego safe storage' &&
          args[3] === '-a' &&
          args[4] === 'ego' &&
          args[5] === '-w'
        ) {
          return { code: 0, timedOut: false, stdout: 'ego-password\n', stderr: '' }
        }
        return { code: 44, timedOut: false, stdout: '', stderr: 'not found' }
      }
    )

    const key = await getEncryptionKey(ego!.keychainService!, ego!.keychainAccount!, ego!)

    expect(key).toEqual({
      mode: 'aes-128-cbc',
      keysByVersion: {
        v10: Buffer.from('b4115d9636cd26c4fe91493694e3ee1c', 'hex')
      }
    })
  })

  it('decrypts the Windows DPAPI key from Ego Lite Local State under User Data', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const egoRoot = join(sandbox, 'LocalAppData', 'Citro Labs', 'ego lite', 'User Data')
    const chromeRoot = join(sandbox, 'LocalAppData', 'Google', 'Chrome', 'User Data')
    mkdirSync(egoRoot, { recursive: true })
    mkdirSync(chromeRoot, { recursive: true })

    const egoBlob = Buffer.from('ego-dpapi-blob')
    const chromeBlob = Buffer.from('chrome-dpapi-blob')
    const localState = (blob: Buffer) =>
      JSON.stringify({
        os_crypt: {
          encrypted_key: Buffer.concat([Buffer.from('DPAPI'), blob]).toString('base64')
        }
      })
    writeFileSync(join(egoRoot, 'Local State'), localState(egoBlob))
    writeFileSync(join(chromeRoot, 'Local State'), localState(chromeBlob))

    const egoWrapped = egoBlob.toString('base64')
    const expectedKey = Buffer.alloc(32, 4)
    dpapiUnprotectMock.mockImplementation(async (wrappedKey: string) =>
      wrappedKey === egoWrapped ? expectedKey : null
    )

    const key = await getEncryptionKey('ego safe storage', 'ego', { family: 'ego-lite' })

    expect(key).toEqual({ mode: 'aes-256-gcm', key: expectedKey })
  })
})
