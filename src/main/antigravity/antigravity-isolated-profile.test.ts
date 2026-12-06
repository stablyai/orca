import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  antigravityAccountIdFromIsolatedHome,
  antigravityIsolatedAcpTokenPath,
  antigravityIsolatedProfileAccountHome,
  antigravityIsolatedProfileDir,
  antigravityProfileFolderName,
  hydrateAntigravityIsolatedProfile,
  isAntigravityIsolatedProfileHome,
  isAntigravityIsolatedProfileHomePath,
  resolveAntigravityLaunchRoute
} from './antigravity-isolated-profile'
import { isAntigravityHostAccountHome } from './antigravity-host-acp'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { credential } from './native-account-test-fixtures'
import type { StoredAntigravityAccount } from './native-account-store'

function timedCredential(subject: string, refresh: number, expiryIso: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      sub: subject,
      email: `${subject}@example.invalid`
    })
  ).toString('base64url')
  return JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: `access-${subject}-${expiryIso}`,
      refresh_token: `refresh-${refresh}`,
      id_token: `e30.${payload}.sig`,
      expiry: expiryIso
    }
  })
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-agy-isolated-profile-test-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('antigravity-isolated-profile', () => {
  it('maps UUID and non-UUID account IDs bijectively without colliding with host or Orca homes', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000'
    const customId = '../escape/attempt'

    expect(antigravityProfileFolderName(uuid)).toBe(`acct-${uuid}`)
    expect(antigravityProfileFolderName(customId)).toMatch(/^acct-h-[0-9a-f]{32}$/)
    expect(antigravityProfileFolderName(customId)).not.toContain('..')
    expect(antigravityProfileFolderName(customId)).not.toContain('/')

    const uuidHome = antigravityIsolatedProfileAccountHome(dir, uuid)
    const customHome = antigravityIsolatedProfileAccountHome(dir, customId)

    expect(isAntigravityIsolatedProfileHome(uuidHome)).toBe(true)
    expect(isAntigravityIsolatedProfileHome(customHome)).toBe(true)
    expect(isAntigravityHostAccountHome(uuidHome)).toBe(false)
    expect(antigravityOrcaHomeFolder(uuidHome)).toBeNull()

    expect(antigravityAccountIdFromIsolatedHome(uuidHome)).toBe(uuid)
    expect(antigravityAccountIdFromIsolatedHome(customHome, [{ id: uuid }, { id: customId }])).toBe(
      customId
    )

    expect(isAntigravityIsolatedProfileHomePath(join(dir, '.gemini'))).toBe(false)
    expect(isAntigravityIsolatedProfileHomePath(join(dir, 'antigravity-agy-chat'))).toBe(false)
    expect(isAntigravityIsolatedProfileHomePath(join(dir, 'antigravity-chat'))).toBe(false)
    expect(
      isAntigravityIsolatedProfileHomePath(join(dir, 'antigravity-accounts', 'profiles', '../etc'))
    ).toBe(false)
  })

  it('hydrates 0o600 token, absorbs strictly fresher matching token, and overwrites mismatched subject token', async () => {
    const accountId = '550e8400-e29b-41d4-a716-446655440001'
    const profileDir = antigravityIsolatedProfileDir(dir, accountId)
    const olderCred = timedCredential('alpha', 1, '2026-06-01T10:00:00.000Z')
    const fresherCred = timedCredential('alpha', 1, '2026-06-01T12:00:00.000Z')
    const otherSubjectCred = timedCredential('bravo', 2, '2026-06-01T23:00:00.000Z')
    const account: StoredAntigravityAccount = {
      id: accountId,
      email: 'alpha@example.invalid',
      subject: 'alpha',
      authMethod: 'consumer',
      credentials: olderCred,
      createdAt: 1,
      updatedAt: 1
    }
    const syncRefreshedCredential = vi.fn(async () => {})
    const env = { HOME: join(dir, 'user-home'), USERPROFILE: join(dir, 'user-home') }

    // Initial hydration writes token from vault.
    const first = await hydrateAntigravityIsolatedProfile({
      profileDir,
      account,
      auth: { method: 'oauth-personal' },
      env,
      role: 'naming',
      syncRefreshedCredential
    })
    expect(first.absorbedFromDisk).toBe(false)
    expect(readFileSync(first.tokenPath, 'utf8')).toBe(olderCred)
    if (process.platform !== 'win32') {
      expect(statSync(first.tokenPath).mode & 0o077).toBe(0)
    }
    expect(syncRefreshedCredential).not.toHaveBeenCalled()

    // Strictly fresher matching token on disk is absorbed back into the vault.
    writeFileSync(first.tokenPath, fresherCred, { mode: 0o600 })
    const second = await hydrateAntigravityIsolatedProfile({
      profileDir,
      account,
      auth: { method: 'oauth-personal' },
      env,
      role: 'naming',
      syncRefreshedCredential
    })
    expect(second.absorbedFromDisk).toBe(true)
    expect(syncRefreshedCredential).toHaveBeenCalledWith(accountId, fresherCred)
    expect(readFileSync(first.tokenPath, 'utf8')).toBe(fresherCred)

    // Even newer token belonging to a DIFFERENT Google subject is overwritten, NEVER absorbed.
    syncRefreshedCredential.mockClear()
    const tokenPath = antigravityIsolatedAcpTokenPath(profileDir)
    await mkdir(join(profileDir, 'antigravity-acp'), { recursive: true })
    writeFileSync(tokenPath, otherSubjectCred, { mode: 0o600 })
    const third = await hydrateAntigravityIsolatedProfile({
      profileDir,
      account,
      auth: { method: 'oauth-personal' },
      env,
      role: 'naming',
      syncRefreshedCredential
    })
    expect(third.absorbedFromDisk).toBe(false)
    expect(syncRefreshedCredential).not.toHaveBeenCalled()
    expect(readFileSync(tokenPath, 'utf8')).toBe(olderCred)
  })

  it('enforces fail-closed FSM routing for missing pinned bot accounts and invalid proxies', () => {
    const validAccount: StoredAntigravityAccount = {
      id: '550e8400-e29b-41d4-a716-446655440002',
      email: 'a@example.invalid',
      subject: 'a',
      authMethod: 'consumer',
      credentials: credential('a'),
      createdAt: 1,
      updatedAt: 1,
      proxyUrl: 'socks5h://1.2.3.4:1080'
    }
    const invalidProxyAccount: StoredAntigravityAccount = {
      ...validAccount,
      id: '550e8400-e29b-41d4-a716-446655440003',
      proxyInvalid: true
    }

    expect(
      resolveAntigravityLaunchRoute({
        authMethod: 'oauth-personal',
        pinnedAccountId: 'missing-id',
        pinnedByBotId: 'bot-1',
        selectedAccountId: validAccount.id,
        accounts: [validAccount],
        hasExistingHostConversation: false,
        stateDirectory: dir,
        hostHome: '/home/u/.gemini'
      })
    ).toMatchObject({ kind: 'refused', reason: 'pinnedAccountMissing' })

    expect(
      resolveAntigravityLaunchRoute({
        authMethod: 'oauth-personal',
        pinnedAccountId: invalidProxyAccount.id,
        pinnedByBotId: 'bot-1',
        selectedAccountId: validAccount.id,
        accounts: [validAccount, invalidProxyAccount],
        hasExistingHostConversation: false,
        stateDirectory: dir,
        hostHome: '/home/u/.gemini'
      })
    ).toMatchObject({ kind: 'refused', reason: 'invalidAccountProxy' })

    expect(
      resolveAntigravityLaunchRoute({
        authMethod: 'oauth-personal',
        selectedAccountId: validAccount.id,
        accounts: [validAccount],
        hasExistingHostConversation: true,
        stateDirectory: dir,
        hostHome: '/home/u/.gemini'
      })
    ).toMatchObject({
      kind: 'legacy-host-saved',
      accountId: validAccount.id,
      proxy: { kind: 'configured', proxyUrl: 'socks5h://1.2.3.4:1080' }
    })
  })
})
