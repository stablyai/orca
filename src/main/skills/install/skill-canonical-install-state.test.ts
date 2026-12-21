import { describe, expect, it } from 'vitest'
import type { SkillPackageManifestV1 } from '../../../shared/skills/packages/skill-package-manifest'
import type {
  SkillDirectoryEntry,
  SkillFilesystemEntryKind,
  SkillInstallFilesystem,
  SkillPathInspection
} from '../filesystem/skill-install-filesystem'
import type { SkillInstallReceiptV1 } from '../transaction-state/skill-install-provenance'
import { inspectSkillCanonicalState } from './skill-canonical-install-state'

const REMOTE_ROOT = '/nonexistent-wsl-root/.agents/skills'
const REMOTE_SKILL = `${REMOTE_ROOT}/my-skill`

function manifest(packageDigest: string): SkillPackageManifestV1 {
  return {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    name: 'my-skill',
    description: 'Test skill',
    createdAt: '2026-08-11T12:00:00.000Z',
    files: [],
    packageDigest
  }
}

function receipt(packageDigest: string): SkillInstallReceiptV1 {
  return {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_0',
    packageDigest,
    archiveSha256: 'a'.repeat(64),
    scope: 'global',
    destinationIdentity: 'global:wsl:Ubuntu',
    canonicalPath: REMOTE_SKILL,
    placements: [],
    installedAt: '2026-08-11T12:00:00.000Z',
    hostIdentity: 'wsl:Ubuntu',
    wslDistro: 'Ubuntu'
  }
}

function createFakeRemoteFilesystem(input: {
  entries?: SkillDirectoryEntry[]
  kind: SkillFilesystemEntryKind
  observedDigest?: string
  listEntriesError?: Error
  inspectPathsError?: Error
}): SkillInstallFilesystem {
  return {
    listEntries: async (directories) => {
      if (input.listEntriesError) {
        throw input.listEntriesError
      }
      return new Map(directories.map((directory) => [directory, input.entries ?? []]))
    },
    inspectPaths: async (paths) => {
      if (input.inspectPathsError) {
        throw input.inspectPathsError
      }
      return new Map<string, SkillPathInspection>(
        paths.map((path) => [path, { kind: input.kind, realpath: null, mtimeMs: null }])
      )
    },
    prepareExtractedSkill: async () => undefined,
    observeSkill: async () => ({
      files: [],
      observedDigest: input.observedDigest ?? 'digest-default'
    }),
    rename: async () => undefined,
    remove: async () => undefined
  }
}

describe('inspectSkillCanonicalState with custom filesystem', () => {
  it('detects case-variant sibling collisions via filesystem.listEntries', async () => {
    const filesystem = createFakeRemoteFilesystem({
      entries: [{ name: 'My-Skill', kind: 'directory' }],
      kind: 'missing'
    })

    const state = await inspectSkillCanonicalState({
      canonicalPath: REMOTE_SKILL,
      manifest: manifest('digest-v1'),
      receipt: null,
      filesystem
    })

    expect(state).toEqual({ kind: 'name-collision' })
  })

  it('detects external symlinks via filesystem.inspectPaths', async () => {
    const filesystem = createFakeRemoteFilesystem({ kind: 'symlink' })

    const state = await inspectSkillCanonicalState({
      canonicalPath: REMOTE_SKILL,
      manifest: manifest('digest-v1'),
      receipt: null,
      filesystem
    })

    expect(state).toEqual({ kind: 'external-link' })
  })

  it('detects regular file collisions via filesystem.inspectPaths', async () => {
    const filesystem = createFakeRemoteFilesystem({ kind: 'file' })

    const state = await inspectSkillCanonicalState({
      canonicalPath: REMOTE_SKILL,
      manifest: manifest('digest-v1'),
      receipt: null,
      filesystem
    })

    expect(state).toEqual({ kind: 'name-collision' })
  })

  it('detects directory states via filesystem.inspectPaths', async () => {
    const cleanUpdate = await inspectSkillCanonicalState({
      canonicalPath: REMOTE_SKILL,
      manifest: manifest('digest-v2'),
      receipt: receipt('digest-v1'),
      filesystem: createFakeRemoteFilesystem({ kind: 'directory', observedDigest: 'digest-v1' })
    })
    expect(cleanUpdate).toEqual({ kind: 'clean-update', digest: 'digest-v1' })

    const unchanged = await inspectSkillCanonicalState({
      canonicalPath: REMOTE_SKILL,
      manifest: manifest('digest-v1'),
      receipt: receipt('digest-v1'),
      filesystem: createFakeRemoteFilesystem({ kind: 'directory', observedDigest: 'digest-v1' })
    })
    expect(unchanged).toEqual({ kind: 'unchanged', digest: 'digest-v1' })

    const modified = await inspectSkillCanonicalState({
      canonicalPath: REMOTE_SKILL,
      manifest: manifest('digest-v2'),
      receipt: receipt('digest-v1'),
      filesystem: createFakeRemoteFilesystem({ kind: 'directory', observedDigest: 'digest-local' })
    })
    expect(modified).toEqual({ kind: 'modified', digest: 'digest-local' })

    const unowned = await inspectSkillCanonicalState({
      canonicalPath: REMOTE_SKILL,
      manifest: manifest('digest-v2'),
      receipt: null,
      filesystem: createFakeRemoteFilesystem({ kind: 'directory', observedDigest: 'digest-local' })
    })
    expect(unowned).toEqual({ kind: 'unowned', digest: 'digest-local' })
  })

  it('propagates listEntries and inspectPaths failures instead of reporting missing', async () => {
    await expect(
      inspectSkillCanonicalState({
        canonicalPath: REMOTE_SKILL,
        manifest: manifest('digest-v1'),
        receipt: null,
        filesystem: createFakeRemoteFilesystem({
          kind: 'missing',
          listEntriesError: new Error('wsl-list-failed')
        })
      })
    ).rejects.toThrow('wsl-list-failed')

    await expect(
      inspectSkillCanonicalState({
        canonicalPath: REMOTE_SKILL,
        manifest: manifest('digest-v1'),
        receipt: null,
        filesystem: createFakeRemoteFilesystem({
          kind: 'missing',
          inspectPathsError: new Error('wsl-inspect-failed')
        })
      })
    ).rejects.toThrow('wsl-inspect-failed')
  })
})
