import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SKILL_INSTALL_PROVIDERS } from '../../../shared/skills/installation/skill-install-providers'
import type { SkillInstallDestinationAuthority } from '../install/skill-install-destinations'
import { installLocalSkillPackage } from '../install/skill-install-transaction'
import { removeSharedSkillInstall } from '../managed-remove/skill-managed-remove-request'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { createSkillPlacementTransaction } from '../provider-placement/skill-placement-transaction-controller'
import { resolveSkillProviderDestinations } from './skill-provider-destinations'

const temporaryDirectories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'orca-skill-provider-destinations-'))
  )
  temporaryDirectories.push(directory)
  return directory
}

async function createTestSkillArchive(root: string, versionId: string, body: string) {
  const source = join(root, `source-${versionId}`)
  await mkdir(source, { recursive: true })
  await writeFile(
    join(source, 'SKILL.md'),
    `---\nname: shared-workspace-skill\ndescription: Test skill\n---\n\n${body}\n`
  )
  return createSkillPackageArchive({
    sourceDirectory: source,
    archivePath: join(root, `${versionId}.tar.gz`),
    packageId: 'package_shared_workspace',
    versionId,
    createdAt: '2026-08-11T12:00:00.000Z'
  })
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('resolveSkillProviderDestinations', () => {
  it('deduplicates providers that legitimately share a workspace skills root without colliding', () => {
    const homeDirectory = join(tmpdir(), 'orca-home')
    const workspaceDirectory = join(tmpdir(), 'orca-workspace')

    const codebuddyDestinations = resolveSkillProviderDestinations({
      scope: 'workspace',
      homeDirectory,
      workspaceDirectory,
      detectedProviders: ['codebuddy', 'codebuddy-cn']
    })

    expect(codebuddyDestinations).toEqual([
      {
        provider: 'codebuddy',
        readsCanonicalRoot: false,
        rootPath: join(workspaceDirectory, '.codebuddy', 'skills')
      }
    ])

    const allWorkspaceDestinations = resolveSkillProviderDestinations({
      scope: 'workspace',
      homeDirectory,
      workspaceDirectory,
      detectedProviders: SKILL_INSTALL_PROVIDERS.map((provider) => provider.id)
    })

    expect(
      allWorkspaceDestinations.filter(
        (destination) => destination.rootPath === join(workspaceDirectory, '.codebuddy', 'skills')
      )
    ).toHaveLength(1)
  })

  it('keeps global codebuddy and codebuddy-cn roots separate and rejects override collisions', () => {
    const homeDirectory = join(tmpdir(), 'orca-home')

    const globalDestinations = resolveSkillProviderDestinations({
      scope: 'global',
      homeDirectory,
      detectedProviders: ['codebuddy', 'codebuddy-cn']
    })

    expect(globalDestinations).toEqual([
      {
        provider: 'codebuddy',
        readsCanonicalRoot: false,
        rootPath: join(homeDirectory, '.codebuddy', 'skills')
      },
      {
        provider: 'codebuddy-cn',
        readsCanonicalRoot: false,
        rootPath: join(homeDirectory, '.codebuddy-cn', 'skills')
      }
    ])

    expect(() =>
      resolveSkillProviderDestinations({
        scope: 'global',
        homeDirectory,
        detectedProviders: ['codebuddy', 'codebuddy-cn'],
        providerRootOverrides: {
          'codebuddy-cn': join(homeDirectory, '.codebuddy', 'skills')
        }
      })
    ).toThrow('skill-install-provider-root-collision')
  })

  it('installs, updates across codebuddy-cn/codebuddy, and removes a workspace skill cleanly', async () => {
    const root = await temporaryDirectory()
    const homeDirectory = join(root, 'home')
    const workspaceDirectory = join(root, 'workspace')
    const stateDirectory = join(root, 'state')
    await mkdir(homeDirectory, { recursive: true })
    await mkdir(workspaceDirectory, { recursive: true })

    const v1 = await createTestSkillArchive(root, 'v1', '# First version')
    const v2 = await createTestSkillArchive(root, 'v2', '# Second version')
    const destinationRoot = join(workspaceDirectory, '.agents', 'skills')
    const installStateDirectory = join(stateDirectory, 'skill-installs')

    // Install with only codebuddy-cn detected first.
    const installedV1 = await installLocalSkillPackage(
      {
        operationId: 'install-cn-only',
        archivePath: v1.archivePath,
        destinationRoot,
        stateDirectory: installStateDirectory,
        scope: 'workspace',
        destinationIdentity: 'workspace:local:ws-1',
        hostIdentity: 'local',
        expectedArchiveSha256: v1.archiveSha256,
        expectedPackageDigest: v1.manifest.packageDigest,
        expectedPackageId: v1.manifest.packageId,
        expectedVersionId: v1.manifest.versionId
      },
      {
        placementTransaction: createSkillPlacementTransaction({
          stateDirectory: installStateDirectory,
          scope: 'workspace',
          homeDirectory,
          workspaceDirectory,
          detectedProviders: ['codebuddy-cn']
        })
      }
    )
    expect(installedV1.status).toBe('installed')
    expect(
      await readFile(
        join(workspaceDirectory, '.codebuddy', 'skills', 'shared-workspace-skill', 'SKILL.md'),
        'utf8'
      )
    ).toContain('# First version')

    // Update with both codebuddy and codebuddy-cn detected on the shared workspace root.
    const updatedV2 = await installLocalSkillPackage(
      {
        operationId: 'update-both-codebuddy',
        archivePath: v2.archivePath,
        destinationRoot,
        stateDirectory: installStateDirectory,
        scope: 'workspace',
        destinationIdentity: 'workspace:local:ws-1',
        hostIdentity: 'local',
        expectedArchiveSha256: v2.archiveSha256,
        expectedPackageDigest: v2.manifest.packageDigest,
        expectedPackageId: v2.manifest.packageId,
        expectedVersionId: v2.manifest.versionId
      },
      {
        placementTransaction: createSkillPlacementTransaction({
          stateDirectory: installStateDirectory,
          scope: 'workspace',
          homeDirectory,
          workspaceDirectory,
          detectedProviders: ['codebuddy', 'codebuddy-cn']
        })
      }
    )
    expect(updatedV2.status).toBe('updated')
    expect(
      await readFile(
        join(workspaceDirectory, '.codebuddy', 'skills', 'shared-workspace-skill', 'SKILL.md'),
        'utf8'
      )
    ).toContain('# Second version')

    // Remove the workspace skill (passes every provider ID as detected).
    const authority: SkillInstallDestinationAuthority = {
      environmentId: 'local',
      homeDirectory,
      resolveWorktree: async () => null,
      resolveFolderWorkspace: async (id) =>
        id === 'ws-1' ? { id: 'ws-1', path: workspaceDirectory } : null
    }
    const removed = await removeSharedSkillInstall(
      {
        operationId: 'remove-workspace-skill',
        name: 'shared-workspace-skill',
        destination: { scope: 'workspace', folderWorkspaceId: 'ws-1' }
      },
      {
        authority,
        stateDirectory,
        detectProviders: async () => ['codebuddy', 'codebuddy-cn']
      }
    )

    expect(removed.status).toBe('removed')
    await expect(
      lstat(join(workspaceDirectory, '.codebuddy', 'skills', 'shared-workspace-skill'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      lstat(join(workspaceDirectory, '.agents', 'skills', 'shared-workspace-skill'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
