import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore, type SecretStore } from '../../../shared/secure-storage/secret-store'
import { loadToken, saveWorkspaceToken } from './linear-token-store'
import {
  getWorkspaceState,
  resetCredentialCaches,
  resetWorkspaceFileCacheToEmpty,
  upsertWorkspace
} from './linear-workspace-registry'
import { resetLegacySharedLinearMigrationForTests } from './linear-shared-dir-migration'

const { mockHomedir } = vi.hoisted(() => ({
  mockHomedir: vi.fn<() => string>()
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: mockHomedir }
})

function createSealedSecretStore(tag: string): SecretStore {
  // Include binary/control bytes so foreign ciphertext cannot be mistaken for legacy printable plaintext.
  const prefix = Buffer.concat([Buffer.from([0x00, 0xff, 0xfe, 0x01]), Buffer.from(`:${tag}:`)])
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => Buffer.concat([prefix, Buffer.from(plainText, 'utf8')]),
    decryptString: (cipher: Buffer) => {
      if (!cipher.subarray(0, prefix.length).equals(prefix)) {
        throw new Error(`Cannot decrypt with store ${tag}`)
      }
      return cipher.subarray(prefix.length).toString('utf8')
    },
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}

describe('Linear credential storage isolation across userData instances', () => {
  let rootTmp: string
  let fakeHome: string
  let prodUserData: string
  let devUserData: string
  let previousUserDataEnv: string | undefined

  beforeEach(() => {
    previousUserDataEnv = process.env.ORCA_USER_DATA_PATH
    rootTmp = mkdtempSync(join(tmpdir(), 'orca-linear-isolation-'))
    fakeHome = join(rootTmp, 'home')
    prodUserData = join(rootTmp, 'appdata', 'orca')
    devUserData = join(rootTmp, 'appdata', 'orca-dev-wt')
    mkdirSync(fakeHome, { recursive: true })
    mkdirSync(prodUserData, { recursive: true })
    mkdirSync(devUserData, { recursive: true })
    mockHomedir.mockReturnValue(fakeHome)
    resetCredentialCaches()
    resetWorkspaceFileCacheToEmpty()
    resetLegacySharedLinearMigrationForTests()
  })

  afterEach(() => {
    if (previousUserDataEnv === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataEnv
    }
    resetCredentialCaches()
    resetWorkspaceFileCacheToEmpty()
    resetLegacySharedLinearMigrationForTests()
    rmSync(rootTmp, { recursive: true, force: true })
  })

  it('keeps prod and dev-worktree Linear tokens isolated so saving in one never breaks decryption in the other', async () => {
    const prodStore = createSealedSecretStore('prod')
    const devStore = createSealedSecretStore('dev-wt')
    const workspace = {
      id: 'ws-bidchex',
      organizationId: 'ws-bidchex',
      organizationName: 'BidChex',
      displayName: 'jpster',
      email: 'joao@bidchex.com'
    }

    // Save in prod instance
    process.env.ORCA_USER_DATA_PATH = prodUserData
    setSecretStore(prodStore)
    await saveWorkspaceToken(workspace.id, 'lin_api_prod_secret')
    await upsertWorkspace(workspace, { select: true })

    // Save a different key in dev-worktree instance with a different SecretStore
    process.env.ORCA_USER_DATA_PATH = devUserData
    setSecretStore(devStore)
    resetCredentialCaches()
    resetWorkspaceFileCacheToEmpty()
    await saveWorkspaceToken(workspace.id, 'lin_api_dev_secret')
    await upsertWorkspace(workspace, { select: true })

    // Returning to prod must still decrypt its own key without error
    process.env.ORCA_USER_DATA_PATH = prodUserData
    setSecretStore(prodStore)
    resetCredentialCaches()
    resetWorkspaceFileCacheToEmpty()
    expect(await loadToken({ force: true, workspaceId: workspace.id })).toBe('lin_api_prod_secret')

    // Returning to dev-worktree must still decrypt its own key without error
    process.env.ORCA_USER_DATA_PATH = devUserData
    setSecretStore(devStore)
    resetCredentialCaches()
    resetWorkspaceFileCacheToEmpty()
    expect(await loadToken({ force: true, workspaceId: workspace.id })).toBe('lin_api_dev_secret')
  })

  it('migrates decryptable legacy ~/.orca credentials to the owning instance and skips foreign ciphertext', async () => {
    const prodStore = createSealedSecretStore('prod')
    const devStore = createSealedSecretStore('dev-wt')
    const workspaceId = 'ws-legacy-1'
    const encodedId = Buffer.from(workspaceId).toString('base64url')

    // Populate legacy shared ~/.orca sealed by prodStore
    const legacyDir = join(fakeHome, '.orca')
    const legacyTokensDir = join(legacyDir, 'linear-tokens')
    mkdirSync(legacyTokensDir, { recursive: true })
    writeFileSync(
      join(legacyTokensDir, `${encodedId}.enc`),
      prodStore.encryptString('lin_api_from_legacy')
    )
    writeFileSync(
      join(legacyDir, 'linear-workspaces.json'),
      JSON.stringify({
        version: 1,
        activeWorkspaceId: workspaceId,
        selectedWorkspaceId: workspaceId,
        workspaces: [
          {
            id: workspaceId,
            organizationId: workspaceId,
            organizationName: 'BidChex',
            displayName: 'jpster',
            email: 'joao@bidchex.com'
          }
        ]
      }),
      'utf8'
    )

    // dev-wt cannot decrypt prod's legacy file, so it should skip it cleanly (no decryption error)
    process.env.ORCA_USER_DATA_PATH = devUserData
    setSecretStore(devStore)
    const devState = await getWorkspaceState()
    expect(devState.workspaces).toEqual([])
    expect(await loadToken({ force: true, workspaceId })).toBeNull()

    // prod CAN decrypt prod's legacy file, so it migrates into prodUserData/linear
    process.env.ORCA_USER_DATA_PATH = prodUserData
    setSecretStore(prodStore)
    resetCredentialCaches()
    resetWorkspaceFileCacheToEmpty()
    const prodState = await getWorkspaceState()
    expect(prodState.workspaces.map((w) => w.id)).toEqual([workspaceId])
    expect(await loadToken({ force: true, workspaceId })).toBe('lin_api_from_legacy')
  })
})
