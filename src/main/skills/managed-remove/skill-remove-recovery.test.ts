import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import { installSharedSkill } from '../install/skill-installation'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import {
  readSkillInstallReceipt,
  writeSkillInstallReceipt,
  writeSkillStateFile,
  type SkillInstallReceiptV1
} from '../transaction-state/skill-install-provenance'
import { recoverPendingSkillTransactions } from '../transaction-state/skill-transaction-startup-recovery'
import {
  recoverSkillRemovalTransaction,
  skillRemovalJournalPath,
  skillRemovalPathExists,
  type SkillRemovalJournalV1
} from './skill-remove-recovery'
import { removeLocalSharedSkill } from './skill-remove-transaction'

it('reinstalls a managed skill after cleanup stopped between backup deletions', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'orca-skill-removal-')))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const source = join(home, 'source')
  const archivePath = join(home, 'demo.tar.gz')
  const content = '---\nname: demo\ndescription: Demo\n---\n\n# Demo\n'
  await mkdir(source)
  await writeFile(join(source, 'SKILL.md'), content)
  await createSkillPackageArchive({
    sourceDirectory: source,
    archivePath,
    packageId: 'package_1',
    versionId: 'version_1'
  })
  const providerRoot = join(home, '.claude', 'skills')
  const canonicalRoot = join(home, '.agents', 'skills')
  const stateDirectory = join(home, 'skill-installs')
  const install = {
    operationId: 'install',
    archivePath,
    homeDirectory: home,
    orcaStateDirectory: home,
    scope: 'global' as const,
    destinationIdentity: 'global:test',
    hostIdentity: 'test',
    detectedProviders: ['claude'],
    providerRootOverrides: { claude: providerRoot }
  }
  expect((await installSharedSkill(install)).status).toBe('installed')
  await expect(
    removeLocalSharedSkill({
      operationId: 'remove',
      stateDirectory,
      canonicalPath: join(canonicalRoot, 'demo'),
      allowedProviderRoots: [providerRoot],
      filesystem: {
        ...nativeSkillInstallFilesystem,
        async remove(path) {
          if (dirname(path) === canonicalRoot) {
            throw new Error('cleanup interrupted')
          }
          await nativeSkillInstallFilesystem.remove(path)
        }
      }
    })
  ).rejects.toThrow('cleanup interrupted')

  expect((await recoverPendingSkillTransactions(stateDirectory)).failures).toEqual([])
  expect(await readdir(canonicalRoot)).toEqual([])
  expect((await installSharedSkill({ ...install, operationId: 'retry' })).status).toBe('installed')
  expect(await readFile(join(providerRoot, 'demo', 'SKILL.md'), 'utf8')).toBe(content)
})

it('checks removal path existence through filesystem.inspectPaths and propagates failures', async () => {
  const virtualPath = join(tmpdir(), 'orca-missing-host-skill-removal-path', 'demo')
  const existingFs: SkillInstallFilesystem = {
    ...nativeSkillInstallFilesystem,
    inspectPaths: async (paths) =>
      new Map(paths.map((path) => [path, { kind: 'directory', realpath: path, mtimeMs: null }]))
  }
  const missingFs: SkillInstallFilesystem = {
    ...nativeSkillInstallFilesystem,
    inspectPaths: async (paths) =>
      new Map(paths.map((path) => [path, { kind: 'missing', realpath: null, mtimeMs: null }]))
  }
  const failingFs: SkillInstallFilesystem = {
    ...nativeSkillInstallFilesystem,
    inspectPaths: async () => {
      throw new Error('wsl unavailable')
    }
  }

  expect(await skillRemovalPathExists(virtualPath, existingFs)).toBe(true)
  expect(await skillRemovalPathExists(virtualPath, missingFs)).toBe(false)
  await expect(skillRemovalPathExists(virtualPath, failingFs)).rejects.toThrow('wsl unavailable')
})

it('restores interrupted removal backups via filesystem.inspectPaths when host lstat cannot see them', async () => {
  const stateDirectory = await realpath(
    await mkdtemp(join(tmpdir(), 'orca-skill-removal-rollback-'))
  )
  onTestFinished(() => rm(stateDirectory, { recursive: true, force: true }))
  const digest = 'a'.repeat(64)
  const canonicalPath = join(stateDirectory, 'virtual-wsl', '.agents', 'skills', 'demo')
  const backupPath = join(dirname(canonicalPath), '.demo.orca-remove-backup-test')
  const receipt: SkillInstallReceiptV1 = {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    packageDigest: digest,
    archiveSha256: 'b'.repeat(64),
    scope: 'global',
    destinationIdentity: 'global:wsl:Ubuntu',
    canonicalPath,
    placements: [
      {
        provider: 'agent-skills',
        path: canonicalPath,
        topology: 'canonical-copy',
        status: 'installed'
      }
    ],
    installedAt: '2026-01-01T00:00:00.000Z',
    hostIdentity: 'wsl:Ubuntu',
    wslDistro: 'Ubuntu'
  }
  const journal: SkillRemovalJournalV1 = {
    schemaVersion: 1,
    operation: 'remove',
    phase: 'moving',
    canonicalPath,
    movedCount: 1,
    moves: [
      {
        sourcePath: canonicalPath,
        backupPath,
        placement: {
          provider: 'agent-skills',
          path: canonicalPath,
          topology: 'canonical-copy',
          status: 'installed'
        },
        expectedDigest: digest
      }
    ],
    receipt,
    allowedProviderRoots: []
  }
  await writeSkillStateFile(skillRemovalJournalPath(stateDirectory, canonicalPath), journal)

  const renamed: [string, string][] = []
  const filesystem: SkillInstallFilesystem = {
    ...nativeSkillInstallFilesystem,
    inspectPaths: async (paths) =>
      new Map(
        paths.map((path) => [
          path,
          path === backupPath
            ? { kind: 'directory', realpath: path, mtimeMs: null }
            : { kind: 'missing', realpath: null, mtimeMs: null }
        ])
      ),
    observeSkill: async () => ({ files: [], observedDigest: digest }),
    rename: async (source, target) => {
      renamed.push([source, target])
    }
  }

  await recoverSkillRemovalTransaction(stateDirectory, canonicalPath, filesystem)
  expect(renamed).toEqual([[backupPath, canonicalPath]])
  expect((await readSkillInstallReceipt(stateDirectory, canonicalPath))?.packageDigest).toBe(digest)
})

it('inspects canonical state and skipped provider placements through filesystem.inspectPaths', async () => {
  const stateDirectory = await realpath(await mkdtemp(join(tmpdir(), 'orca-skill-removal-wsl-')))
  onTestFinished(() => rm(stateDirectory, { recursive: true, force: true }))
  const digest = 'a'.repeat(64)
  const canonicalPath = join(stateDirectory, 'virtual-wsl', '.agents', 'skills', 'demo')
  const providerRoot = join(stateDirectory, 'virtual-wsl', '.claude', 'skills')
  const skippedHistoricalRoot = join(stateDirectory, 'virtual-wsl', '.old-claude', 'skills')
  const providerPath = join(providerRoot, 'demo')
  const skippedHistoricalPath = join(skippedHistoricalRoot, 'demo')
  const receipt: SkillInstallReceiptV1 = {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    packageDigest: digest,
    archiveSha256: 'b'.repeat(64),
    scope: 'global',
    destinationIdentity: 'global:wsl:Ubuntu',
    canonicalPath,
    placements: [
      {
        provider: 'claude',
        path: providerPath,
        topology: 'provider-alias',
        status: 'installed'
      },
      {
        provider: 'claude',
        path: skippedHistoricalPath,
        topology: 'provider-alias',
        status: 'skipped'
      },
      {
        provider: 'agent-skills',
        path: canonicalPath,
        topology: 'canonical-copy',
        status: 'installed'
      }
    ],
    installedAt: '2026-01-01T00:00:00.000Z',
    hostIdentity: 'wsl:Ubuntu',
    wslDistro: 'Ubuntu'
  }
  await writeSkillInstallReceipt(stateDirectory, receipt)

  const symlinkConflict = await removeLocalSharedSkill({
    operationId: 'remove-conflict',
    canonicalPath,
    stateDirectory,
    allowedProviderRoots: [providerRoot],
    filesystem: {
      ...nativeSkillInstallFilesystem,
      inspectPaths: async (paths) =>
        new Map(paths.map((path) => [path, { kind: 'symlink', realpath: null, mtimeMs: null }]))
    }
  })
  expect(symlinkConflict.status).toBe('conflict')
  expect(symlinkConflict.conflict?.kind).toBe('external-link')

  await expect(
    removeLocalSharedSkill({
      operationId: 'remove-error',
      canonicalPath,
      stateDirectory,
      allowedProviderRoots: [providerRoot],
      filesystem: {
        ...nativeSkillInstallFilesystem,
        inspectPaths: async () => {
          throw new Error('wsl unreachable')
        }
      }
    })
  ).rejects.toThrow('wsl unreachable')
  expect(await readSkillInstallReceipt(stateDirectory, canonicalPath)).not.toBeNull()

  const authorizedMutationRoots: string[] = []
  const authorizedReadRoots: string[] = []
  const renamed: [string, string][] = []
  const removed: string[] = []
  const result = await removeLocalSharedSkill({
    operationId: 'remove-partial',
    canonicalPath,
    stateDirectory,
    allowedProviderRoots: [providerRoot],
    filesystem: {
      ...nativeSkillInstallFilesystem,
      authorizeRoots: (paths) => {
        authorizedMutationRoots.push(...paths)
      },
      authorizeReadRoots: (paths) => {
        authorizedReadRoots.push(...paths)
      },
      inspectPaths: async (paths) =>
        new Map(
          paths.map((path) => {
            if (path === canonicalPath) {
              return [path, { kind: 'directory', realpath: path, mtimeMs: null }]
            }
            if (path === providerPath || path === skippedHistoricalPath) {
              return [path, { kind: 'symlink', realpath: null, mtimeMs: null }]
            }
            return [path, { kind: 'missing', realpath: null, mtimeMs: null }]
          })
        ),
      aliasTargets: async () => false,
      observeSkill: async () => ({ files: [], observedDigest: digest }),
      rename: async (source, target) => {
        renamed.push([source, target])
      },
      remove: async (path) => {
        removed.push(path)
      }
    }
  })

  expect(authorizedMutationRoots).not.toContain(skippedHistoricalRoot)
  expect(authorizedReadRoots).toContain(skippedHistoricalRoot)
  expect(result.status).toBe('partial')
  expect(renamed).toHaveLength(1)
  expect(renamed[0]?.[0]).toBe(canonicalPath)
  expect(removed).toEqual([renamed[0]?.[1]])
  expect(result.placements).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: canonicalPath, status: 'removed' }),
      expect.objectContaining({ path: providerPath, status: 'skipped' }),
      expect.objectContaining({ path: skippedHistoricalPath, status: 'skipped' })
    ])
  )
})
