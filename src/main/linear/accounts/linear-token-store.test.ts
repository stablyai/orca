import { mkdtempSync, rmSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'

const state = vi.hoisted(() => ({ dir: '', request: vi.fn() }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof Os>()),
  homedir: () => state.dir
}))
vi.mock('../../network/main-session-fetch', () => ({ mainSessionFetch: state.request }))

state.dir = mkdtempSync(join(tmpdir(), 'orca-linear-token-'))
let trusted = true
const NOW = 1_800_000_000_000
vi.useFakeTimers({ toFake: ['Date'], now: NOW })

const { keepConnectedLinearLogin } = await import('./linear-login-store')
const { loadCredential } = await import('./linear-token-store')
const { getClients } = await import('./linear-account-client')

async function connect(id: string, expiresInMs: number): Promise<void> {
  await keepConnectedLinearLogin(
    {
      accessToken: `access-${id}`,
      refreshToken: `refresh-${id}`,
      expiresAt: NOW + expiresInMs,
      clientId: 'client'
    },
    { workspace: { id, name: id, urlKey: id }, identity: { userId: id, name: id, handle: id } }
  )
}

beforeEach(() => {
  trusted = true
  state.request.mockReset().mockReturnValue(new Promise(() => {}))
  _resetRequireOsBackedCredentialProtectionForTests()
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeSealing: () => (trusted ? { kind: 'os-keychain' } : { kind: 'none', reason: 'locked' }),
    encryptString: (text) => Buffer.from(`sealed(${text})`),
    decryptString: (cipher) => cipher.toString().replace(/^sealed\((.*)\)$/s, '$1'),
    describeProtectionGap: () => null
  })
})
afterAll(() => {
  vi.useRealTimers()
  _resetRequireOsBackedCredentialProtectionForTests()
  _resetSecretStoreForTests()
  rmSync(state.dir, { recursive: true, force: true })
})

it.each([false, true])(
  'uses a still-valid login in its last hour without waiting (setting %s)',
  async (required) => {
    await connect(`valid-${required}`, 30 * 60_000)
    trusted = !required
    setRequireOsBackedCredentialProtectionResolver(() => required)
    await expect(loadCredential(`valid-${required}`)).resolves.toMatchObject({
      accessToken: `access-valid-${required}`
    })
  }
)

it('refuses an expired login without failing an all-workspaces read', async () => {
  await connect('expired', -1)
  trusted = false
  setRequireOsBackedCredentialProtectionResolver(() => true)
  await expect(loadCredential('expired')).rejects.toThrow('OS-backed protection is required')
  const ids = (await getClients('all')).map((entry) => entry.workspace.id)
  expect(ids).toEqual(['valid-false', 'valid-true'])
  await expect(getClients('expired')).rejects.toThrow('OS-backed protection is required')
  expect(String(state.request.mock.calls.map(([, init]) => init?.body))).not.toContain('expired')
})
