import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { applyManagedDshPatch } from './dsh-home-patch'
import { dshHookService } from './hook-service'
import {
  buildDshManagedHooksFile,
  getDshManagedCommand,
  getDshManagedHooksPath,
  getDshManagedScriptPath
} from './hook-settings'

const USER_ROWS = ['- id: llm-deepseek', '  config:', "    apiKeyEnv: 'MY_KEY'", ''].join('\n')

function seedManagedHooksJson(managedHooksPath: string): void {
  mkdirSync(join(managedHooksPath, '..'), { recursive: true })
  writeFileSync(
    managedHooksPath,
    buildDshManagedHooksFile(getDshManagedCommand(getDshManagedScriptPath()))
  )
}

describe('DshHookService relative DSH_HOME cleanup', () => {
  let root: string
  let home: string
  let workDir: string
  let originalCwd: string

  beforeEach(() => {
    originalCwd = process.cwd()
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-dsh-hooks-')))
    home = join(root, 'home')
    workDir = join(root, 'work')
    mkdirSync(home, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    homedirMock.mockReturnValue(home)
    process.chdir(workDir)
    vi.stubEnv('DSH_HOME', '')
  })

  afterEach(() => {
    process.chdir(originalCwd)
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('strips a pre-update Orca block from a relative DSH_HOME patch file while preserving user rows', async () => {
    const managedHooksPath = getDshManagedHooksPath()
    const legacyDir = join(workDir, 'custom-dsh')
    const legacyConfigPath = join(legacyDir, 'cordis.patch.yml')
    const canonicalConfigPath = join(home, '.dsh', 'cordis.patch.yml')
    mkdirSync(legacyDir, { recursive: true })
    seedManagedHooksJson(managedHooksPath)
    writeFileSync(legacyConfigPath, applyManagedDshPatch(USER_ROWS, managedHooksPath) ?? '')
    vi.stubEnv('DSH_HOME', 'custom-dsh')

    const removed = await dshHookService.remove()

    expect(removed).toEqual({
      agent: 'dsh',
      state: 'not_installed',
      configPath: canonicalConfigPath,
      managedHooksPresent: false,
      detail: null
    })
    expect(existsSync(managedHooksPath)).toBe(false)
    expect(existsSync(canonicalConfigPath)).toBe(false)
    expect(readFileSync(legacyConfigPath, 'utf-8')).toBe(USER_ROWS)
  })

  it.skipIf(process.platform === 'win32')(
    'does not follow symlinked legacy relative patch files or directories',
    async () => {
      const managedHooksPath = getDshManagedHooksPath()
      const targetContent = applyManagedDshPatch(USER_ROWS, managedHooksPath) ?? ''

      const realTargetDir = join(root, 'outside')
      const realTargetFile = join(realTargetDir, 'target.yml')
      const symlinkFileDir = join(workDir, 'link-file-dsh')
      mkdirSync(realTargetDir, { recursive: true })
      mkdirSync(symlinkFileDir, { recursive: true })
      writeFileSync(realTargetFile, targetContent)
      symlinkSync(realTargetFile, join(symlinkFileDir, 'cordis.patch.yml'))
      seedManagedHooksJson(managedHooksPath)
      vi.stubEnv('DSH_HOME', 'link-file-dsh')
      expect((await dshHookService.remove()).state).toBe('not_installed')
      expect(readFileSync(realTargetFile, 'utf-8')).toBe(targetContent)

      const realDshDir = join(root, 'outside-dir')
      const realDshPatch = join(realDshDir, 'cordis.patch.yml')
      mkdirSync(realDshDir, { recursive: true })
      writeFileSync(realDshPatch, targetContent)
      symlinkSync(realDshDir, join(workDir, 'link-dir-dsh'))
      seedManagedHooksJson(managedHooksPath)
      vi.stubEnv('DSH_HOME', 'link-dir-dsh')
      expect((await dshHookService.remove()).state).toBe('not_installed')
      expect(readFileSync(realDshPatch, 'utf-8')).toBe(targetContent)
    }
  )

  it('ignores relative DSH_HOME blocks pointing to another hooks file and does not create missing directories', async () => {
    const managedHooksPath = getDshManagedHooksPath()
    seedManagedHooksJson(managedHooksPath)
    vi.stubEnv('DSH_HOME', 'missing-dsh')
    expect((await dshHookService.remove()).state).toBe('not_installed')
    expect(existsSync(join(workDir, 'missing-dsh'))).toBe(false)

    const foreignDir = join(workDir, 'foreign-dsh')
    const foreignPatch = join(foreignDir, 'cordis.patch.yml')
    mkdirSync(foreignDir, { recursive: true })
    const foreignContent =
      applyManagedDshPatch(USER_ROWS, '/other/user/.orca/agent-hooks/dsh-hooks.json') ?? ''
    writeFileSync(foreignPatch, foreignContent)
    seedManagedHooksJson(managedHooksPath)
    vi.stubEnv('DSH_HOME', 'foreign-dsh')
    expect((await dshHookService.remove()).state).toBe('not_installed')
    expect(readFileSync(foreignPatch, 'utf-8')).toBe(foreignContent)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps dsh-hooks.json and returns a read error when the legacy relative patch file is unreadable',
    async () => {
      const managedHooksPath = getDshManagedHooksPath()
      const legacyDir = join(workDir, 'locked-dsh')
      const legacyConfigPath = join(legacyDir, 'cordis.patch.yml')
      mkdirSync(legacyDir, { recursive: true })
      seedManagedHooksJson(managedHooksPath)
      writeFileSync(legacyConfigPath, applyManagedDshPatch(USER_ROWS, managedHooksPath) ?? '')
      chmodSync(legacyConfigPath, 0o000)
      vi.stubEnv('DSH_HOME', 'locked-dsh')

      try {
        const removed = await dshHookService.remove()
        expect(removed).toMatchObject({
          agent: 'dsh',
          state: 'error',
          failureKind: 'read',
          configPath: legacyConfigPath
        })
        expect(existsSync(managedHooksPath)).toBe(true)
        expect(await dshHookService.getStatus()).toMatchObject({
          agent: 'dsh',
          state: 'error',
          failureKind: 'read',
          configPath: legacyConfigPath
        })
      } finally {
        chmodSync(legacyConfigPath, 0o600)
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports surviving legacy relative hooks after a read-only directory blocks removal',
    async () => {
      const managedHooksPath = getDshManagedHooksPath()
      const legacyDir = join(workDir, 'ro-dsh')
      const legacyConfigPath = join(legacyDir, 'cordis.patch.yml')
      mkdirSync(legacyDir, { recursive: true })
      seedManagedHooksJson(managedHooksPath)
      writeFileSync(legacyConfigPath, applyManagedDshPatch(USER_ROWS, managedHooksPath) ?? '')
      chmodSync(legacyDir, 0o500)
      vi.stubEnv('DSH_HOME', 'ro-dsh')

      try {
        await expect(dshHookService.remove()).rejects.toMatchObject({ code: 'EACCES' })
        expect(existsSync(managedHooksPath)).toBe(true)
        const expected = {
          agent: 'dsh',
          state: 'installed',
          configPath: legacyConfigPath,
          managedHooksPresent: true,
          detail: null
        }
        expect(await dshHookService.getStatus()).toEqual(expected)
        // Canonical package withholding must not hide a surviving legacy relative hook block.
        expect(
          await dshHookService.getStatus(async () => ({
            detail: 'Canonical profiles lack hook packages.',
            noProfileCanLoad: true
          }))
        ).toEqual(expected)
      } finally {
        chmodSync(legacyDir, 0o700)
      }
    }
  )

  it('ignores foreign pointers, symlinks, and unreadable relative patches when dsh-hooks.json is absent in getStatus', async () => {
    const managedHooksPath = getDshManagedHooksPath()
    const canonicalConfigPath = join(home, '.dsh', 'cordis.patch.yml')
    const foreignDir = join(workDir, 'foreign-status-dsh')
    mkdirSync(foreignDir, { recursive: true })
    writeFileSync(
      join(foreignDir, 'cordis.patch.yml'),
      applyManagedDshPatch(USER_ROWS, '/other/user/.orca/agent-hooks/dsh-hooks.json') ?? ''
    )
    seedManagedHooksJson(managedHooksPath)
    vi.stubEnv('DSH_HOME', 'foreign-status-dsh')
    expect(await dshHookService.getStatus()).toEqual({
      agent: 'dsh',
      state: 'not_installed',
      configPath: canonicalConfigPath,
      managedHooksPresent: false,
      detail: null
    })

    if (process.platform !== 'win32') {
      const targetDir = join(root, 'symlink-status-target')
      const targetPatch = join(targetDir, 'cordis.patch.yml')
      const linkDir = join(workDir, 'symlink-status-dsh')
      mkdirSync(targetDir, { recursive: true })
      mkdirSync(linkDir, { recursive: true })
      writeFileSync(targetPatch, applyManagedDshPatch(USER_ROWS, managedHooksPath) ?? '')
      symlinkSync(targetPatch, join(linkDir, 'cordis.patch.yml'))
      vi.stubEnv('DSH_HOME', 'symlink-status-dsh')
      expect((await dshHookService.getStatus()).state).toBe('not_installed')
    }

    rmSync(managedHooksPath, { force: true })
    const legacyDir = join(workDir, 'absent-hooks-dsh')
    const legacyPatch = join(legacyDir, 'cordis.patch.yml')
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(legacyPatch, applyManagedDshPatch(USER_ROWS, managedHooksPath) ?? '')
    vi.stubEnv('DSH_HOME', 'absent-hooks-dsh')
    expect((await dshHookService.getStatus()).state).toBe('not_installed')

    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(legacyPatch, 0o000)
      try {
        expect((await dshHookService.getStatus()).state).toBe('not_installed')
      } finally {
        chmodSync(legacyPatch, 0o600)
      }
    }
  })
})
