import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import type { SkillInstallReceiptV1 } from '../transaction-state/skill-install-provenance'
import {
  placementPathExists,
  settleDesiredPlacementArtifacts
} from './skill-placement-artifact-recovery'
import type {
  SkillPlacementJournalActionV1,
  SkillPlacementJournalV1
} from './skill-placement-recovery-journal'
import { isRemovableSkillPlacement } from './skill-removable-placement'

it('checks placement path existence through filesystem.inspectPaths and propagates failures', async () => {
  const virtualPath = join(tmpdir(), 'orca-missing-host-placement-path', 'demo')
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

  expect(await placementPathExists(virtualPath, existingFs)).toBe(true)
  expect(await placementPathExists(virtualPath, missingFs)).toBe(false)
  await expect(placementPathExists(virtualPath, failingFs)).rejects.toThrow('wsl unavailable')
})

it('settles interrupted placement backups through filesystem.inspectPaths when host lstat cannot see them', async () => {
  const root = join(tmpdir(), 'orca-missing-host-placement-settle')
  const canonicalPath = join(root, '.agents', 'skills', 'demo')
  const providerRoot = join(root, '.claude', 'skills')
  const destinationPath = join(providerRoot, 'demo')
  const stagingPath = join(providerRoot, '.demo.orca-placement-stage-1')
  const backupPath = join(providerRoot, '.demo.orca-placement-backup-1')
  const previousDigest = 'a'.repeat(64)
  const nextDigest = 'b'.repeat(64)
  const previousReceipt: SkillInstallReceiptV1 = {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    packageDigest: previousDigest,
    archiveSha256: 'c'.repeat(64),
    scope: 'global',
    destinationIdentity: 'global:wsl:Ubuntu',
    canonicalPath,
    placements: [
      {
        provider: 'claude',
        path: destinationPath,
        topology: 'independent-copy',
        status: 'installed'
      }
    ],
    installedAt: '2026-01-01T00:00:00.000Z',
    hostIdentity: 'wsl:Ubuntu',
    wslDistro: 'Ubuntu'
  }
  const action: SkillPlacementJournalActionV1 = {
    provider: 'claude',
    destinationPath,
    rootPath: providerRoot,
    desired: true,
    stagingPath,
    backupPath
  }
  const journal: SkillPlacementJournalV1 = {
    schemaVersion: 1,
    operation: 'place',
    canonicalPath,
    packageDigest: nextDigest,
    fileModes: [],
    receipt: { ...previousReceipt, versionId: 'version_2', packageDigest: nextDigest },
    previousReceipt,
    providers: ['claude'],
    actions: [action],
    wslDistro: 'Ubuntu'
  }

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
    observeSkill: async () => ({ files: [], observedDigest: previousDigest }),
    rename: async (source, target) => {
      renamed.push([source, target])
    }
  }

  expect(await settleDesiredPlacementArtifacts(journal, action, filesystem)).toBe(true)
  expect(renamed).toEqual([[backupPath, destinationPath]])
})

it('inspects independent-copy placements through filesystem.inspectPaths when checking removability', async () => {
  const root = join(tmpdir(), 'orca-missing-host-removable-placement')
  const canonicalPath = join(root, '.agents', 'skills', 'demo')
  const providerRoot = join(root, '.claude', 'skills')
  const placementPath = join(providerRoot, 'demo')
  const digest = 'a'.repeat(64)
  const placement = {
    provider: 'claude',
    path: placementPath,
    topology: 'independent-copy' as const,
    status: 'installed' as const
  }
  const receipt: SkillInstallReceiptV1 = {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    packageDigest: digest,
    archiveSha256: 'b'.repeat(64),
    scope: 'global',
    destinationIdentity: 'global:wsl:Ubuntu',
    canonicalPath,
    placements: [placement],
    installedAt: '2026-01-01T00:00:00.000Z',
    hostIdentity: 'wsl:Ubuntu',
    wslDistro: 'Ubuntu'
  }

  const directoryFs: SkillInstallFilesystem = {
    ...nativeSkillInstallFilesystem,
    inspectPaths: async (paths) =>
      new Map(paths.map((path) => [path, { kind: 'directory', realpath: path, mtimeMs: null }])),
    observeSkill: async () => ({ files: [], observedDigest: digest })
  }
  const missingFs: SkillInstallFilesystem = {
    ...nativeSkillInstallFilesystem,
    inspectPaths: async (paths) =>
      new Map(paths.map((path) => [path, { kind: 'missing', realpath: null, mtimeMs: null }]))
  }
  const failingFs: SkillInstallFilesystem = {
    ...nativeSkillInstallFilesystem,
    inspectPaths: async () => {
      throw new Error('wsl unreachable')
    }
  }

  expect(
    await isRemovableSkillPlacement({
      placement,
      receipt,
      allowedProviderRoots: [providerRoot],
      filesystem: directoryFs
    })
  ).toBe(true)
  expect(
    await isRemovableSkillPlacement({
      placement,
      receipt,
      allowedProviderRoots: [providerRoot],
      filesystem: missingFs
    })
  ).toBe(false)
  await expect(
    isRemovableSkillPlacement({
      placement,
      receipt,
      allowedProviderRoots: [providerRoot],
      filesystem: failingFs
    })
  ).rejects.toThrow('wsl unreachable')
})
