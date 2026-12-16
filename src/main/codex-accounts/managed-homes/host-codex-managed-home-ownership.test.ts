import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertOwnedHostCodexManagedHomePath,
  readHostCodexManagedHomeVerdict,
  readOwnedHostCodexManagedHome
} from './host-codex-managed-home-ownership'

describe('assertOwnedHostCodexManagedHomePath', () => {
  let rootDir: string
  let userDataDir: string
  let systemHomePath: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-managed-home-ownership-'))
    userDataDir = join(rootDir, 'user-data')
    systemHomePath = join(rootDir, 'home', '.codex')
    mkdirSync(join(userDataDir, 'codex-accounts'), { recursive: true })
    mkdirSync(systemHomePath, { recursive: true })
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('rejects an account path redirected into the sandboxed system Codex home', () => {
    const systemAccountHome = join(systemHomePath, 'account-1', 'home')
    mkdirSync(systemAccountHome, { recursive: true })
    writeFileSync(join(systemAccountHome, '.orca-managed-home'), 'account-1\n', 'utf-8')
    const sentinelPath = join(systemHomePath, 'auth.json')
    writeFileSync(sentinelPath, 'system-auth\n', 'utf-8')

    rmSync(join(userDataDir, 'codex-accounts'), { recursive: true, force: true })
    symlinkSync(
      systemHomePath,
      join(userDataDir, 'codex-accounts'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    expect(() =>
      assertOwnedHostCodexManagedHomePath({
        candidatePath: join(userDataDir, 'codex-accounts', 'account-1', 'home'),
        managedAccountsRoot: join(userDataDir, 'codex-accounts'),
        systemCodexHomePath: systemHomePath,
        expectedAccountId: 'account-1'
      })
    ).toThrow('resolves inside the system Codex home')
    expect(readFileSync(sentinelPath, 'utf-8')).toBe('system-auth\n')
  })

  it('owns a home whose marker was renamed when it got junctions', () => {
    const accountHome = join(userDataDir, 'codex-accounts', 'account-1', 'home')
    mkdirSync(accountHome, { recursive: true })
    writeFileSync(join(accountHome, '.orca-managed-home-linked'), 'account-1\n', 'utf-8')

    expect(
      assertOwnedHostCodexManagedHomePath({
        candidatePath: accountHome,
        managedAccountsRoot: join(userDataDir, 'codex-accounts'),
        systemCodexHomePath: systemHomePath,
        expectedAccountId: 'account-1'
      })
    ).toBe(realpathSync(accountHome))
  })

  it('rejects a persisted home or marker belonging to another account', () => {
    const accountHome = join(userDataDir, 'codex-accounts', 'account-2', 'home')
    mkdirSync(accountHome, { recursive: true })
    writeFileSync(join(accountHome, '.orca-managed-home'), 'account-2\n', 'utf-8')

    expect(() =>
      assertOwnedHostCodexManagedHomePath({
        candidatePath: accountHome,
        managedAccountsRoot: join(userDataDir, 'codex-accounts'),
        systemCodexHomePath: systemHomePath,
        expectedAccountId: 'account-1'
      })
    ).toThrow('does not match its persisted account ID')
  })

  it('readHostCodexManagedHomeVerdict distinguishes owned, untrusted, and indeterminate async verdicts', async () => {
    const accountsRoot = join(userDataDir, 'codex-accounts')
    const accountHome = join(accountsRoot, 'account-1', 'home')
    mkdirSync(accountHome, { recursive: true })
    const markerPath = join(accountHome, '.orca-managed-home')
    writeFileSync(markerPath, 'account-1\n', 'utf-8')

    const options = {
      candidatePath: accountHome,
      managedAccountsRoot: accountsRoot,
      systemCodexHomePath: systemHomePath,
      expectedAccountId: 'account-1'
    }

    await expect(readHostCodexManagedHomeVerdict(options)).resolves.toEqual({
      kind: 'owned',
      homePath: realpathSync(accountHome)
    })
    await expect(readOwnedHostCodexManagedHome(options)).resolves.toBe(realpathSync(accountHome))

    await expect(
      readHostCodexManagedHomeVerdict({ ...options, expectedAccountId: 'account-2' })
    ).resolves.toMatchObject({ kind: 'untrusted' })
    await expect(
      readOwnedHostCodexManagedHome({ ...options, expectedAccountId: 'account-2' })
    ).resolves.toBeNull()

    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(markerPath, 0o000)
      try {
        await expect(readHostCodexManagedHomeVerdict(options)).resolves.toMatchObject({
          kind: 'indeterminate'
        })
        await expect(readOwnedHostCodexManagedHome(options)).resolves.toBeNull()
      } finally {
        chmodSync(markerPath, 0o600)
      }
    }
  })
})
