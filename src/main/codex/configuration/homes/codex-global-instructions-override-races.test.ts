import { createHash } from 'node:crypto'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'

const hooks = vi.hoisted(
  (): {
    homedir: string
    onBeforeAsyncSymlink?: (target: string) => void
    onBeforeAsyncExclusivePublish?: (target: string) => void
    onBeforeAsyncRename?: (from: string, to: string) => void
    onBeforeAsyncUnlink?: (path: string) => void
    onBeforeAsyncReadFile?: (path: string) => void
    onBeforeSyncSymlink?: (target: string) => void
    onBeforeSyncCp?: (dest: string) => void
  } => ({ homedir: '' })
)

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => hooks.homedir || actual.homedir() }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  const patched = {
    ...actual,
    symlink: async (
      target: Parameters<typeof actual.symlink>[0],
      path: Parameters<typeof actual.symlink>[1],
      type?: Parameters<typeof actual.symlink>[2]
    ) => {
      hooks.onBeforeAsyncSymlink?.(String(path))
      return actual.symlink(target, path, type)
    },
    link: async (
      existingPath: Parameters<typeof actual.link>[0],
      newPath: Parameters<typeof actual.link>[1]
    ) => {
      hooks.onBeforeAsyncExclusivePublish?.(String(newPath))
      return actual.link(existingPath, newPath)
    },
    writeFile: async (
      file: Parameters<typeof actual.writeFile>[0],
      data: Parameters<typeof actual.writeFile>[1],
      options?: Parameters<typeof actual.writeFile>[2]
    ) => {
      if (
        typeof options === 'object' &&
        options !== null &&
        'flag' in options &&
        options.flag === 'wx' &&
        String(file).endsWith('AGENTS.override.md')
      ) {
        hooks.onBeforeAsyncExclusivePublish?.(String(file))
      }
      return actual.writeFile(file, data, options)
    },
    rename: async (
      oldPath: Parameters<typeof actual.rename>[0],
      newPath: Parameters<typeof actual.rename>[1]
    ) => {
      hooks.onBeforeAsyncRename?.(String(oldPath), String(newPath))
      return actual.rename(oldPath, newPath)
    },
    unlink: async (path: Parameters<typeof actual.unlink>[0]) => {
      hooks.onBeforeAsyncUnlink?.(String(path))
      return actual.unlink(path)
    },
    readFile: async (
      path: Parameters<typeof actual.readFile>[0],
      options?: Parameters<typeof actual.readFile>[1]
    ) => {
      hooks.onBeforeAsyncReadFile?.(String(path))
      return options === undefined ? actual.readFile(path) : actual.readFile(path, options)
    }
  }
  return { ...patched, default: patched }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const patched = {
    ...actual,
    symlinkSync: (
      target: Parameters<typeof actual.symlinkSync>[0],
      path: Parameters<typeof actual.symlinkSync>[1],
      type?: Parameters<typeof actual.symlinkSync>[2]
    ) => {
      hooks.onBeforeSyncSymlink?.(String(path))
      return actual.symlinkSync(target, path, type)
    },
    cpSync: (
      source: Parameters<typeof actual.cpSync>[0],
      destination: Parameters<typeof actual.cpSync>[1],
      opts?: Parameters<typeof actual.cpSync>[2]
    ) => {
      hooks.onBeforeSyncCp?.(String(destination))
      return actual.cpSync(source, destination, opts)
    }
  }
  return { ...patched, default: patched }
})

const realFs = await vi.importActual<typeof NodeFs>('node:fs')

import { prepareCodexAiVaultSessionResume } from '../../history/resume/codex-ai-vault-session-resume'
import { prepareCodexPinnedLaunchHome } from '../../history/resume/codex-pinned-launch-home-preparation'
import {
  isCodexGlobalInstructionsOverrideError,
  syncAndVerifyCodexGlobalInstructionsOverrideForLaunch,
  verifyCodexGlobalInstructionsOverrideForLaunch
} from './codex-global-instructions-override'
import {
  syncCodexGlobalInstructionsIntoManagedHome,
  syncSystemCodexResourcesIntoManagedHome
} from './codex-home-paths'
import {
  getResourceCopyMarkerPath,
  readCopiedResourceMarker
} from './codex-managed-home-resource-copy-marker'

const OVERRIDE_V1 = 'Global policy\r\nAPPROVED-0001\r\n'
const OVERRIDE_V2 = 'Global policy\r\nAPPROVED-0002\r\n'
const ACCOUNT_FILE = 'Account local override\r\nACCOUNT-OWNED\r\n'

function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

function errnoError(code: string, message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code })
}

let fakeHomeDir: string
let userDataDir: string
let systemHome: string
let previousUserDataPath: string | undefined

beforeEach(() => {
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
  fakeHomeDir = realFs.mkdtempSync(join(tmpdir(), 'orca-codex-override-race-home-'))
  userDataDir = realFs.mkdtempSync(join(tmpdir(), 'orca-codex-override-race-data-'))
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = userDataDir
  hooks.homedir = fakeHomeDir
  systemHome = join(fakeHomeDir, '.codex')
  realFs.mkdirSync(systemHome, { recursive: true })
})

afterEach(() => {
  delete hooks.onBeforeAsyncSymlink
  delete hooks.onBeforeAsyncExclusivePublish
  delete hooks.onBeforeAsyncRename
  delete hooks.onBeforeAsyncUnlink
  delete hooks.onBeforeAsyncReadFile
  delete hooks.onBeforeSyncSymlink
  delete hooks.onBeforeSyncCp
  hooks.homedir = ''
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  realFs.rmSync(fakeHomeDir, { recursive: true, force: true })
  realFs.rmSync(userDataDir, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
})

describe('AGENTS.override.md race, rollback, cleanup, and error-wrapping safety', () => {
  it('never overwrites an account-owned file that appears before async symlink or copy publication', async () => {
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)

    // 1. Symlink-mode EEXIST race.
    const symlinkHome = join(userDataDir, 'async-symlink-race')
    realFs.mkdirSync(symlinkHome, { recursive: true })
    hooks.onBeforeAsyncSymlink = (target) => {
      if (target.endsWith('AGENTS.override.md')) {
        realFs.writeFileSync(target, ACCOUNT_FILE)
      }
    }
    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: symlinkHome,
        preferCopy: false
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'account-conflict'
    )
    expect(realFs.readFileSync(join(symlinkHome, 'AGENTS.override.md'), 'utf8')).toBe(ACCOUNT_FILE)
    delete hooks.onBeforeAsyncSymlink

    // 2. Copy-only mode race.
    const copyHome = join(userDataDir, 'async-copy-race')
    realFs.mkdirSync(copyHome, { recursive: true })
    hooks.onBeforeAsyncExclusivePublish = (target) => {
      if (target.endsWith('AGENTS.override.md')) {
        realFs.writeFileSync(target, ACCOUNT_FILE)
      }
    }
    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: copyHome,
        preferCopy: true
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'account-conflict'
    )
    expect(realFs.readFileSync(join(copyHome, 'AGENTS.override.md'), 'utf8')).toBe(ACCOUNT_FILE)
  })

  it('serializes overlapping refreshes and never rolls back a newer committed marker', async () => {
    const managedHome = join(userDataDir, 'concurrent-home')
    realFs.mkdirSync(managedHome, { recursive: true })
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)
    await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: managedHome,
      preferCopy: true
    })

    // 1. Overlapping concurrent launches refreshing V1 -> V2 both succeed consistently.
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
    const [first, second] = await Promise.all([
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: managedHome,
        preferCopy: true
      }),
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: managedHome,
        preferCopy: true
      })
    ])
    expect(first.sha256).toBe(sha256(OVERRIDE_V2))
    expect(second.sha256).toBe(sha256(OVERRIDE_V2))
    expect(realFs.readFileSync(join(managedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)
    expect(readCopiedResourceMarker(managedHome, 'AGENTS.override.md')?.contentHash).toBe(
      sha256(OVERRIDE_V2)
    )

    // 2. Rollback guard: if another process commits copy V2 + marker V2 before our rename fails,
    // our rollback must NOT restore stale marker V1 over marker V2.
    const rollbackHome = join(userDataDir, 'rollback-guard-home')
    realFs.mkdirSync(rollbackHome, { recursive: true })
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)
    await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: rollbackHome,
      preferCopy: true
    })
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
    const markerPath = getResourceCopyMarkerPath(rollbackHome, 'AGENTS.override.md')
    hooks.onBeforeAsyncRename = (_from, to) => {
      if (to.endsWith('AGENTS.override.md')) {
        // Simulate another process committing V2 copy + its own V2 marker right before our rename fails.
        realFs.writeFileSync(to, OVERRIDE_V2)
        realFs.writeFileSync(
          markerPath,
          `${JSON.stringify({ sourcePath: join(systemHome, 'AGENTS.override.md'), contentHash: sha256(OVERRIDE_V2), writeToken: 'other-process' }, null, 2)}\n`
        )
        throw errnoError('EBUSY', 'simulated concurrent rename failure')
      }
    }
    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: rollbackHome,
        preferCopy: true
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'stale-managed-override'
    )
    delete hooks.onBeforeAsyncRename
    expect(readCopiedResourceMarker(rollbackHome, 'AGENTS.override.md')?.contentHash).toBe(
      sha256(OVERRIDE_V2)
    )
  })

  it('retains the ownership marker when deleting a removed override fails with EPERM', async () => {
    // 1. Copy cleanup branch.
    const copyHome = join(userDataDir, 'cleanup-eperm-copy')
    realFs.mkdirSync(copyHome, { recursive: true })
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)
    await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: copyHome,
      preferCopy: true
    })
    realFs.rmSync(join(systemHome, 'AGENTS.override.md'))
    hooks.onBeforeAsyncUnlink = (path) => {
      if (path.endsWith('AGENTS.override.md')) {
        throw errnoError('EPERM', 'simulated delete denial')
      }
    }
    await syncAndVerifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: copyHome,
      requireCurrent: false
    })
    delete hooks.onBeforeAsyncUnlink

    // Marker must still be present so recreating global with V2 refreshes cleanly (no false conflict).
    expect(readCopiedResourceMarker(copyHome, 'AGENTS.override.md')?.contentHash).toBe(
      sha256(OVERRIDE_V1)
    )
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
    const refreshed = await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: copyHome,
      preferCopy: true
    })
    expect(refreshed.sha256).toBe(sha256(OVERRIDE_V2))
    expect(realFs.readFileSync(join(copyHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)

    // 2. Symlink cleanup branch (non-Windows).
    if (process.platform !== 'win32') {
      const customGlobal = join(fakeHomeDir, 'custom-link-source')
      const linkHome = join(userDataDir, 'cleanup-eperm-link')
      realFs.mkdirSync(customGlobal, { recursive: true })
      realFs.mkdirSync(linkHome, { recursive: true })
      realFs.writeFileSync(join(customGlobal, 'AGENTS.override.md'), OVERRIDE_V1)
      vi.stubEnv('CODEX_HOME', customGlobal)
      realFs.rmSync(join(systemHome, 'AGENTS.override.md'))
      await verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: linkHome,
        preferCopy: false
      })
      expect(readCopiedResourceMarker(linkHome, 'AGENTS.override.md')?.isLink).toBe(true)

      realFs.rmSync(join(customGlobal, 'AGENTS.override.md'))
      hooks.onBeforeAsyncUnlink = (path) => {
        if (path.endsWith('AGENTS.override.md')) {
          throw errnoError('EPERM', 'simulated symlink delete denial')
        }
      }
      await syncAndVerifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: linkHome,
        requireCurrent: false
      })
      delete hooks.onBeforeAsyncUnlink
      expect(readCopiedResourceMarker(linkHome, 'AGENTS.override.md')?.isLink).toBe(true)
    }
  })

  it('wraps filesystem errors in CodexGlobalInstructionsOverrideError and rethrows them on fork launches', async () => {
    const managedHome = join(userDataDir, 'fork-fs-error-home')
    const sessionsDir = join(managedHome, 'sessions', '2026', '01', '01')
    realFs.mkdirSync(sessionsDir, { recursive: true })
    const rolloutPath = join(
      sessionsDir,
      'rollout-2026-01-01T00-00-00-11111111-2222-3333-4444-555555555555.jsonl'
    )
    realFs.writeFileSync(rolloutPath, '{"type":"session_meta"}\n')
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
    await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: managedHome,
      preferCopy: true
    })

    const causeError = errnoError('EACCES', 'simulated read permission denied')
    hooks.onBeforeAsyncReadFile = (path) => {
      if (
        path.startsWith(realFs.realpathSync(managedHome)) &&
        path.endsWith('AGENTS.override.md')
      ) {
        throw causeError
      }
    }

    await expect(
      verifyCodexGlobalInstructionsOverrideForLaunch({ managedHomePath: managedHome })
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.cause === causeError
    )

    // Fork resume must rethrow wrapped FS error when strict mode is enabled.
    const strictSettings = {
      ...getDefaultSettings(fakeHomeDir),
      codexRequireGlobalInstructionsOverride: true
    }
    await expect(
      prepareCodexAiVaultSessionResume(
        {
          agent: 'codex',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          filePath: rolloutPath,
          codexHome: managedHome,
          fork: true
        },
        {
          runtimeHome: {
            isHostSystemDefaultRealHomeSelected: () => false,
            resolveSelectedHostAccountCodexHomePathForResumeAsync: async () => managedHome,
            getHostCodexHomePathsForSessionDiscovery: () => [managedHome]
          },
          systemCodexHomePath: systemHome,
          preparePinnedLaunchHome: (home) =>
            prepareCodexPinnedLaunchHome(
              {
                getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
                getSettings: () => strictSettings,
                ensureSocketGuard: () => {}
              },
              home
            )
        }
      )
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.cause === causeError
    )

    // Default-off remains non-blocking on FS error.
    await expect(
      syncAndVerifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: managedHome,
        requireCurrent: false
      })
    ).resolves.toBeUndefined()
    delete hooks.onBeforeAsyncReadFile

    // Unlink failure when retiring a stale Orca symlink is also wrapped in CodexGlobalInstructionsOverrideError.
    if (process.platform !== 'win32') {
      const oldCustomGlobal = join(fakeHomeDir, 'old-custom-global')
      const linkHome = join(userDataDir, 'fork-unlink-error-home')
      realFs.mkdirSync(oldCustomGlobal, { recursive: true })
      realFs.mkdirSync(linkHome, { recursive: true })
      realFs.writeFileSync(join(oldCustomGlobal, 'AGENTS.override.md'), OVERRIDE_V1)
      vi.stubEnv('CODEX_HOME', oldCustomGlobal)
      await verifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: linkHome,
        preferCopy: false
      })
      vi.stubEnv('CODEX_HOME', undefined)
      const unlinkError = errnoError('EPERM', 'simulated stale link unlink denial')
      hooks.onBeforeAsyncUnlink = (path) => {
        if (path.endsWith('AGENTS.override.md')) {
          throw unlinkError
        }
      }
      await expect(
        verifyCodexGlobalInstructionsOverrideForLaunch({ managedHomePath: linkHome })
      ).rejects.toSatisfy(
        (error: unknown) =>
          isCodexGlobalInstructionsOverrideError(error) && error.cause === unlinkError
      )
      delete hooks.onBeforeAsyncUnlink
    }
  })

  it('never overwrites an account AGENTS.override.md that appears during synchronous sync', () => {
    realFs.writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)

    // 1. Symlink-fallback EEXIST race.
    const symlinkHome = join(userDataDir, 'sync-symlink-race')
    realFs.mkdirSync(symlinkHome, { recursive: true })
    hooks.onBeforeSyncSymlink = (target) => {
      if (target.endsWith('AGENTS.override.md')) {
        realFs.writeFileSync(target, ACCOUNT_FILE)
      }
    }
    syncSystemCodexResourcesIntoManagedHome(symlinkHome)
    expect(realFs.readFileSync(join(symlinkHome, 'AGENTS.override.md'), 'utf8')).toBe(ACCOUNT_FILE)
    delete hooks.onBeforeSyncSymlink

    // 2. Copy-only mode race.
    const copyHome = join(userDataDir, 'sync-copy-race')
    realFs.mkdirSync(copyHome, { recursive: true })
    hooks.onBeforeSyncCp = (dest) => {
      if (dest.includes('AGENTS.override.md')) {
        realFs.writeFileSync(join(copyHome, 'AGENTS.override.md'), ACCOUNT_FILE)
      }
    }
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: copyHome
    })
    expect(realFs.readFileSync(join(copyHome, 'AGENTS.override.md'), 'utf8')).toBe(ACCOUNT_FILE)
  })
})
