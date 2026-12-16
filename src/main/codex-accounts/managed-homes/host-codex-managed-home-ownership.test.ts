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
  isManagedCodexHomePermissionDeniedError,
  ManagedCodexHomeTemporarilyUnavailableError,
  ManagedCodexHomeUnreadableForUserError,
  readHostCodexManagedHomeVerdict,
  readOwnedHostCodexManagedHome,
  retryOnWindowsEperm,
  SystemCodexHomeReadError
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
  })

  it('classifies Windows EPERM vs EACCES vs EBUSY without misclassifying EBUSY or ~/.codex errors', async () => {
    const eacces = Object.assign(new Error('EACCES'), { code: 'EACCES' })
    const eperm = Object.assign(new Error('EPERM'), { code: 'EPERM' })
    const ebusy = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })

    expect(isManagedCodexHomePermissionDeniedError(eacces, 'win32')).toBe(true)
    expect(isManagedCodexHomePermissionDeniedError(eperm, 'win32')).toBe(false)
    expect(isManagedCodexHomePermissionDeniedError(eperm, 'darwin')).toBe(true)
    expect(isManagedCodexHomePermissionDeniedError(ebusy, 'win32')).toBe(false)

    // Bounded Windows EPERM retries escalate persistent EPERM, recover on transient EPERM, and rethrow EBUSY.
    const winRetry = { platform: 'win32' as const, retries: 2, delayMs: 0, sleep: async () => {} }
    await expect(
      retryOnWindowsEperm(() => {
        throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: eperm })
      }, winRetry)
    ).resolves.toMatchObject({ kind: 'permission-denied' })

    let attempts = 0
    await expect(
      retryOnWindowsEperm(() => {
        attempts += 1
        if (attempts === 1) {
          throw eperm
        }
        return 'ok'
      }, winRetry)
    ).resolves.toEqual({ kind: 'ok', value: 'ok' })

    await expect(
      retryOnWindowsEperm(() => {
        throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: ebusy })
      }, winRetry)
    ).rejects.toThrow(ManagedCodexHomeTemporarilyUnavailableError)

    await expect(
      retryOnWindowsEperm(() => {
        throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, {
          cause: new SystemCodexHomeReadError(eperm)
        })
      }, winRetry)
    ).rejects.toThrow(ManagedCodexHomeTemporarilyUnavailableError)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports unreadable-for-user on chmod 000 marker while keeping ~/.codex EACCES temporarily-locked',
    async () => {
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

      chmodSync(markerPath, 0o000)
      try {
        await expect(readHostCodexManagedHomeVerdict(options)).resolves.toMatchObject({
          kind: 'indeterminate',
          reason: 'unreadable-for-user'
        })
        expect(() => assertOwnedHostCodexManagedHomePath(options)).toThrow(
          ManagedCodexHomeUnreadableForUserError
        )
      } finally {
        chmodSync(markerPath, 0o600)
      }

      // An unreadable ~/.codex must stay temporarily-locked rather than telling the user to re-sign in to a managed account.
      const systemParent = join(rootDir, 'home')
      chmodSync(systemParent, 0o000)
      try {
        const systemVerdict = await readHostCodexManagedHomeVerdict(options)
        expect(systemVerdict).toMatchObject({
          kind: 'indeterminate',
          reason: 'temporarily-locked'
        })
        if (systemVerdict.kind === 'indeterminate') {
          expect(systemVerdict.error).toBeInstanceOf(SystemCodexHomeReadError)
        }
      } finally {
        chmodSync(systemParent, 0o700)
      }
    }
  )
})
