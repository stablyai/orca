import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleCodexProjectTrustRequest } from '../../trust/project-trust/codex-project-trust-worker-entry'
import type { NamedCodexHomeGuard } from '../../trust/project-trust/codex-project-trust-worker-protocol'
import {
  CodexGlobalInstructionsOverrideError,
  syncAndVerifyCodexGlobalInstructionsOverrideForLaunch,
  verifyCodexGlobalInstructionsOverrideForLaunch
} from './codex-global-instructions-override'
import {
  syncCodexGlobalInstructionsIntoManagedHome,
  syncSystemCodexResourcesIntoManagedHome
} from './codex-home-paths'
import { readCopiedResourceMarker } from './codex-managed-home-resource-copy-marker'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const OVERRIDE_V1 = 'Global policy block\r\nAPPROVED-0001\r\n'
const OVERRIDE_V2 = 'Global policy block\r\nAPPROVED-0002\r\n'

function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

let fakeHomeDir: string
let userDataDir: string
let systemHome: string
let managedRoot: string
let previousUserDataPath: string | undefined

function createManagedHome(accountId: string): { homePath: string; guard: NamedCodexHomeGuard } {
  const homePath = join(managedRoot, accountId, 'home')
  mkdirSync(homePath, { recursive: true })
  writeFileSync(join(homePath, '.orca-managed-home'), `${accountId}\n`)
  return {
    homePath,
    guard: {
      account: {
        id: accountId,
        email: `${accountId}@synthetic.test`,
        managedHomePath: homePath,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        lastAuthenticatedAt: 1_700_000_000_000
      },
      managedAccountsRoot: managedRoot,
      systemHome,
      ownershipOnly: true
    }
  }
}

beforeEach(() => {
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
  fakeHomeDir = mkdtempSync(join(tmpdir(), 'orca-codex-override-home-'))
  userDataDir = mkdtempSync(join(tmpdir(), 'orca-codex-override-data-'))
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = userDataDir
  homedirMock.mockReturnValue(fakeHomeDir)
  systemHome = join(fakeHomeDir, '.codex')
  managedRoot = join(userDataDir, 'codex-accounts')
  mkdirSync(systemHome, { recursive: true })
  writeFileSync(join(systemHome, 'AGENTS.md'), 'Ordinary global instructions\n')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(fakeHomeDir, { recursive: true, force: true })
  rmSync(userDataDir, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
})

describe('managed Codex home AGENTS.override.md mirroring (#99083)', () => {
  it('mirrors AGENTS.override.md via mirrorResources across two synthetic homes and updates both revisions', async () => {
    const homeA = createManagedHome('account-a')
    const homeB = createManagedHome('account-b')
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)

    const firstA = await handleCodexProjectTrustRequest({
      id: 1,
      kind: 'mirrorResources',
      guard: homeA.guard
    })
    const firstB = await handleCodexProjectTrustRequest({
      id: 2,
      kind: 'mirrorResources',
      guard: homeB.guard
    })
    expect(firstA).toEqual({ id: 1, ok: true })
    expect(firstB).toEqual({ id: 2, ok: true })
    expect(readFileSync(join(homeA.homePath, 'AGENTS.md'), 'utf8')).toBe(
      'Ordinary global instructions\n'
    )
    expect(readFileSync(join(homeA.homePath, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)
    expect(readFileSync(join(homeB.homePath, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)

    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
    await handleCodexProjectTrustRequest({ id: 3, kind: 'mirrorResources', guard: homeA.guard })
    await handleCodexProjectTrustRequest({ id: 4, kind: 'mirrorResources', guard: homeB.guard })

    expect(readFileSync(join(homeA.homePath, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)
    expect(readFileSync(join(homeB.homePath, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)
  })

  it('updates copy-mode mirrors, cleans up removed global overrides, and preserves unmanaged or locally-edited account files', () => {
    const copyHomeA = join(userDataDir, 'copy-home-a')
    const copyHomeB = join(userDataDir, 'copy-home-b')
    const unmanagedHome = join(userDataDir, 'unmanaged-home')
    mkdirSync(unmanagedHome, { recursive: true })
    writeFileSync(join(unmanagedHome, 'AGENTS.override.md'), OVERRIDE_V1)
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)

    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: copyHomeA
    })
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: copyHomeB
    })
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: unmanagedHome
    })

    expect(readFileSync(join(copyHomeA, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)
    expect(readCopiedResourceMarker(copyHomeA, 'AGENTS.override.md')?.contentHash).toBe(
      sha256(OVERRIDE_V1)
    )
    expect(readCopiedResourceMarker(unmanagedHome, 'AGENTS.override.md')).toBeNull()

    // Locally modify copyHomeB away from Orca's mirrored revision.
    writeFileSync(join(copyHomeB, 'AGENTS.override.md'), 'Account B custom override\r\n')
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)

    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: copyHomeA
    })
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: copyHomeB
    })
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: unmanagedHome
    })

    // Unmodified Orca copy updates cleanly; unmanaged and locally modified files stay untouched.
    expect(readFileSync(join(copyHomeA, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)
    expect(readCopiedResourceMarker(copyHomeA, 'AGENTS.override.md')?.contentHash).toBe(
      sha256(OVERRIDE_V2)
    )
    expect(readFileSync(join(copyHomeB, 'AGENTS.override.md'), 'utf8')).toBe(
      'Account B custom override\r\n'
    )
    expect(existsSync(join(copyHomeB, 'AGENTS.override.md.orca-backup'))).toBe(false)
    expect(readFileSync(join(unmanagedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)

    // Removing the global override removes Orca's untouched copy while preserving account files.
    rmSync(join(systemHome, 'AGENTS.override.md'))
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: copyHomeA
    })
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: copyHomeB
    })
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: unmanagedHome
    })

    expect(existsSync(join(copyHomeA, 'AGENTS.override.md'))).toBe(false)
    expect(readCopiedResourceMarker(copyHomeA, 'AGENTS.override.md')).toBeNull()
    expect(readFileSync(join(copyHomeB, 'AGENTS.override.md'), 'utf8')).toBe(
      'Account B custom override\r\n'
    )
    expect(readFileSync(join(unmanagedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)
  })

  it.skipIf(process.platform === 'win32')(
    'never writes through or deletes an external symlink in a managed home',
    () => {
      const outside = join(fakeHomeDir, 'outside-secret.md')
      const managedHome = join(userDataDir, 'escape-home')
      mkdirSync(managedHome, { recursive: true })
      writeFileSync(outside, 'outside-original\n')
      writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
      symlinkSync(outside, join(managedHome, 'AGENTS.override.md'))

      syncSystemCodexResourcesIntoManagedHome(managedHome)
      expect(lstatSync(join(managedHome, 'AGENTS.override.md')).isSymbolicLink()).toBe(true)
      expect(readFileSync(outside, 'utf8')).toBe('outside-original\n')

      rmSync(join(systemHome, 'AGENTS.override.md'))
      syncSystemCodexResourcesIntoManagedHome(managedHome)
      expect(lstatSync(join(managedHome, 'AGENTS.override.md')).isSymbolicLink()).toBe(true)
      expect(readFileSync(outside, 'utf8')).toBe('outside-original\n')
    }
  )
})

describe('strict global AGENTS.override.md verification', () => {
  it('blocks missing global override in strict mode and allows launch in default mode', async () => {
    const managedHome = join(userDataDir, 'strict-missing')
    mkdirSync(managedHome, { recursive: true })

    await expect(
      syncAndVerifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: managedHome,
        requireCurrent: false
      })
    ).resolves.toBeUndefined()

    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: managedHome,
        preferCopy: true
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CodexGlobalInstructionsOverrideError &&
        error.reason === 'missing-global-override' &&
        error.message.includes(join(systemHome, 'AGENTS.override.md'))
    )
  })

  it('refreshes stale Orca-managed copies atomically in copy mode while preserving raw CRLF bytes', async () => {
    const managedHome = join(userDataDir, 'strict-copy-refresh')
    mkdirSync(managedHome, { recursive: true })
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)

    const first = await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: managedHome,
      preferCopy: true
    })
    expect(first.sha256).toBe(sha256(OVERRIDE_V1))
    const actualV1 = readFileSync(join(managedHome, 'AGENTS.override.md'))
    const expectedV1 = Buffer.from(OVERRIDE_V1, 'utf8')
    expect(actualV1.length).toBe(expectedV1.length)
    expect(actualV1.equals(expectedV1)).toBe(true)

    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
    const second = await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: managedHome,
      preferCopy: true
    })
    expect(second.sha256).toBe(sha256(OVERRIDE_V2))
    const actualV2 = readFileSync(join(managedHome, 'AGENTS.override.md'))
    const expectedV2 = Buffer.from(OVERRIDE_V2, 'utf8')
    expect(actualV2.length).toBe(expectedV2.length)
    expect(actualV2.equals(expectedV2)).toBe(true)
    expect(readCopiedResourceMarker(managedHome, 'AGENTS.override.md')?.contentHash).toBe(
      sha256(OVERRIDE_V2)
    )
  })

  it('stops launch on unmanaged or locally-edited account override conflicts while preserving account files untouched', async () => {
    const unmanagedHome = join(userDataDir, 'strict-conflict-unmanaged')
    const editedHome = join(userDataDir, 'strict-conflict-edited')
    const dirConflictHome = join(userDataDir, 'strict-conflict-dir')
    mkdirSync(unmanagedHome, { recursive: true })
    mkdirSync(editedHome, { recursive: true })
    mkdirSync(join(dirConflictHome, 'AGENTS.override.md'), { recursive: true })

    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)
    writeFileSync(join(unmanagedHome, 'AGENTS.override.md'), OVERRIDE_V1)
    await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: editedHome,
      preferCopy: true
    })
    writeFileSync(join(editedHome, 'AGENTS.override.md'), 'Edited account override\r\n')
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)

    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: unmanagedHome,
        preferCopy: true
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CodexGlobalInstructionsOverrideError &&
        error.reason === 'account-conflict' &&
        error.expectedSha256 === sha256(OVERRIDE_V2) &&
        error.actualSha256 === sha256(OVERRIDE_V1) &&
        error.message.includes(sha256(OVERRIDE_V1).slice(0, 12)) &&
        error.message.includes(sha256(OVERRIDE_V2).slice(0, 12))
    )
    expect(readFileSync(join(unmanagedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)

    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: editedHome,
        preferCopy: true
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CodexGlobalInstructionsOverrideError && error.reason === 'account-conflict'
    )
    expect(readFileSync(join(editedHome, 'AGENTS.override.md'), 'utf8')).toBe(
      'Edited account override\r\n'
    )

    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: dirConflictHome,
        preferCopy: true
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CodexGlobalInstructionsOverrideError && error.reason === 'account-conflict'
    )
    expect(lstatSync(join(dirConflictHome, 'AGENTS.override.md')).isDirectory()).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'rejects external, dangling, and metadata escape symlinks while accepting canonical global symlinks',
    async () => {
      const outside = join(fakeHomeDir, 'outside-override.md')
      const outsideMeta = join(fakeHomeDir, 'outside-meta')
      mkdirSync(outsideMeta, { recursive: true })
      writeFileSync(outside, 'outside-override\n')
      writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)

      const escapeHome = join(userDataDir, 'strict-escape-file')
      mkdirSync(escapeHome, { recursive: true })
      symlinkSync(outside, join(escapeHome, 'AGENTS.override.md'))
      await expect(
        verifyCodexGlobalInstructionsOverrideForLaunch({ managedHomePath: escapeHome })
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof CodexGlobalInstructionsOverrideError && error.reason === 'unsafe-symlink'
      )
      expect(readFileSync(outside, 'utf8')).toBe('outside-override\n')

      const danglingHome = join(userDataDir, 'strict-escape-dangling')
      mkdirSync(danglingHome, { recursive: true })
      symlinkSync(join(fakeHomeDir, 'nonexistent.md'), join(danglingHome, 'AGENTS.override.md'))
      await expect(
        verifyCodexGlobalInstructionsOverrideForLaunch({ managedHomePath: danglingHome })
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof CodexGlobalInstructionsOverrideError && error.reason === 'unsafe-symlink'
      )
      expect(lstatSync(join(danglingHome, 'AGENTS.override.md')).isSymbolicLink()).toBe(true)

      const metaEscapeHome = join(userDataDir, 'strict-escape-meta')
      mkdirSync(metaEscapeHome, { recursive: true })
      symlinkSync(outsideMeta, join(metaEscapeHome, '.orca-resource-copies'))
      await expect(
        verifyCodexGlobalInstructionsOverrideForLaunch({
          managedHomePath: metaEscapeHome,
          preferCopy: true
        })
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof CodexGlobalInstructionsOverrideError && error.reason === 'unsafe-symlink'
      )
      expect(existsSync(join(outsideMeta, 'AGENTS.override.md.json'))).toBe(false)

      const validLinkHome = join(userDataDir, 'strict-valid-link')
      mkdirSync(validLinkHome, { recursive: true })
      symlinkSync(join(systemHome, 'AGENTS.override.md'), join(validLinkHome, 'AGENTS.override.md'))
      const verified = await verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: validLinkHome
      })
      expect(verified.sha256).toBe(sha256(OVERRIDE_V2))
    }
  )
})
