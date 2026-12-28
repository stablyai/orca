import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { installLocalSkillPackage, type LocalSkillInstallInput } from './skill-install-transaction'
import { nativeSkillInstallFilesystem } from '../filesystem/skill-install-filesystem'

const temporaryDirectories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-skill-install-test-'))
  temporaryDirectories.push(directory)
  return directory
}

async function packageVersion(root: string, version: string, body: string, name = 'test-skill') {
  const source = join(root, `source-${version}`)
  await mkdir(source, { recursive: true })
  await writeFile(
    join(source, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Test skill\n---\n\n${body}\n`
  )
  return createSkillPackageArchive({
    sourceDirectory: source,
    archivePath: join(root, `${version}.tar.gz`),
    packageId: 'package_1',
    versionId: version,
    createdAt: '2026-08-11T12:00:00.000Z'
  })
}

function installInput(
  root: string,
  archive: Awaited<ReturnType<typeof packageVersion>>,
  overrides: Partial<LocalSkillInstallInput> = {}
): LocalSkillInstallInput {
  return {
    operationId: `operation-${archive.manifest.versionId}`,
    archivePath: archive.archivePath,
    destinationRoot: join(root, 'skills'),
    stateDirectory: join(root, 'state'),
    scope: 'global',
    destinationIdentity: 'global:test-host',
    hostIdentity: 'test-host',
    expectedArchiveSha256: archive.archiveSha256,
    expectedPackageDigest: archive.manifest.packageDigest,
    expectedPackageId: archive.manifest.packageId,
    expectedVersionId: archive.manifest.versionId,
    ...overrides
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true }))
  )
})

describe('skill install transaction', () => {
  it('refuses to overwrite a modified receipt-owned installation', async () => {
    const root = await temporaryDirectory()
    const first = await packageVersion(root, 'version_1', '# First')
    const second = await packageVersion(root, 'version_2', '# Second')
    await installLocalSkillPackage(installInput(root, first))
    await writeFile(join(root, 'skills', 'test-skill', 'local.md'), 'local change')

    const result = await installLocalSkillPackage(installInput(root, second))

    expect(result.status).toBe('conflict')
    expect(result.conflict?.kind).toBe('modified')
    expect(await readFile(join(root, 'skills', 'test-skill', 'local.md'), 'utf8')).toBe(
      'local change'
    )
  })

  it("updates another installer's files only while they are as that installer left them", async () => {
    const root = await temporaryDirectory()
    const first = await packageVersion(root, 'version_1', '# First')
    const second = await packageVersion(root, 'version_2', '# Second')
    const skillFile = join(root, 'skills', 'test-skill', 'SKILL.md')
    const takeOver = () =>
      installLocalSkillPackage(
        installInput(root, second, {
          stateDirectory: join(root, 'host-state'),
          knownDigests: [first.manifest.packageDigest]
        })
      )
    await installLocalSkillPackage(installInput(root, first))
    const untouched = await readFile(skillFile, 'utf8')
    await writeFile(skillFile, 'my own words')

    expect((await takeOver()).conflict?.kind).toBe('unowned')
    expect(await readFile(skillFile, 'utf8')).toBe('my own words')
    await writeFile(skillFile, untouched)
    expect((await takeOver()).status).toBe('installed')
    expect(await readFile(skillFile, 'utf8')).toContain('# Second')
  })

  it('asks before replacing an untouched folder that was renamed from another known skill', async () => {
    const root = await temporaryDirectory()
    const other = await packageVersion(root, 'other_1', '# Other', 'other-skill')
    const archive = await packageVersion(root, 'version_2', '# Second')
    await installLocalSkillPackage(installInput(root, other))
    await rename(join(root, 'skills', 'other-skill'), join(root, 'skills', 'test-skill'))

    const result = await installLocalSkillPackage(
      installInput(root, archive, {
        stateDirectory: join(root, 'host-state'),
        knownDigests: [other.manifest.packageDigest]
      })
    )

    expect(result.conflict?.kind).toBe('unowned')
    expect(await readFile(join(root, 'skills', 'test-skill', 'SKILL.md'), 'utf8')).toContain(
      '# Other'
    )
  })

  it('rejects a case-insensitive sibling collision before destination mutation', async () => {
    const root = await temporaryDirectory()
    const archive = await packageVersion(root, 'version_1', '# Cloud')
    const collision = join(root, 'skills', 'TEST-SKILL')
    await mkdir(collision, { recursive: true })
    await writeFile(join(collision, 'SKILL.md'), 'existing case variant')

    const result = await installLocalSkillPackage(installInput(root, archive))

    expect(result).toMatchObject({ status: 'conflict', conflict: { kind: 'name-collision' } })
    expect(await readFile(join(collision, 'SKILL.md'), 'utf8')).toBe('existing case variant')
  })

  it('restores the previous version when commit is interrupted after backup', async () => {
    const root = await temporaryDirectory()
    const first = await packageVersion(root, 'version_1', '# First')
    const second = await packageVersion(root, 'version_2', '# Second')
    await installLocalSkillPackage(installInput(root, first))
    let renameCount = 0
    const interruptedFilesystem = {
      ...nativeSkillInstallFilesystem,
      rename: async (source: string, target: string): Promise<void> => {
        renameCount += 1
        if (renameCount === 3) {
          throw new Error('injected-commit-interruption')
        }
        await nativeSkillInstallFilesystem.rename(source, target)
      }
    }

    await expect(
      installLocalSkillPackage(installInput(root, second, { filesystem: interruptedFilesystem }))
    ).rejects.toThrow('injected-commit-interruption')
    expect(await readFile(join(root, 'skills', 'test-skill', 'SKILL.md'), 'utf8')).toContain(
      '# First'
    )

    const retried = await installLocalSkillPackage(installInput(root, second))
    expect(retried.status).toBe('updated')
    expect(await readFile(join(root, 'skills', 'test-skill', 'SKILL.md'), 'utf8')).toContain(
      '# Second'
    )
  })

  it('serializes simultaneous installs without duplicate provenance or staging bytes', async () => {
    const root = await temporaryDirectory()
    const archive = await packageVersion(root, 'version_1', '# Concurrent')

    const results = await Promise.all([
      installLocalSkillPackage(installInput(root, archive, { operationId: 'concurrent-a' })),
      installLocalSkillPackage(installInput(root, archive, { operationId: 'concurrent-b' }))
    ])

    expect(results.map((result) => result.status).sort()).toEqual(['installed', 'unchanged'])
    expect(await readFile(join(root, 'skills', 'test-skill', 'SKILL.md'), 'utf8')).toContain(
      '# Concurrent'
    )
    expect((await readdir(join(root, 'skills'))).filter((name) => name.includes('.orca-'))).toEqual(
      []
    )
    expect(await readdir(join(root, 'state', 'receipts'))).toHaveLength(1)
  })

  it('invalidates a plan when destination state changes immediately before commit', async () => {
    const root = await temporaryDirectory()
    const archive = await packageVersion(root, 'version_1', '# Cloud')
    const canonicalPath = join(root, 'skills', 'test-skill')
    let injected = false
    const changingFilesystem = {
      ...nativeSkillInstallFilesystem,
      rename: async (source: string, target: string): Promise<void> => {
        await nativeSkillInstallFilesystem.rename(source, target)
        if (!injected && target.includes('.orca-staging-')) {
          injected = true
          await mkdir(canonicalPath)
          await writeFile(join(canonicalPath, 'SKILL.md'), 'local content')
        }
      }
    }

    const result = await installLocalSkillPackage(
      installInput(root, archive, { filesystem: changingFilesystem })
    )

    expect(result).toMatchObject({
      status: 'conflict',
      errorCategory: 'skill-install-conflict-stale-preview'
    })
    expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toBe('local content')
    expect((await readdir(join(root, 'skills'))).filter((name) => name.includes('.orca-'))).toEqual(
      []
    )
  })

  it('restores the old version when cancellation arrives before canonical placement', async () => {
    const root = await temporaryDirectory()
    const first = await packageVersion(root, 'version_1', '# First')
    const second = await packageVersion(root, 'version_2', '# Second')
    await installLocalSkillPackage(installInput(root, first))
    const controller = new AbortController()
    const cancellingFilesystem = {
      ...nativeSkillInstallFilesystem,
      rename: async (source: string, target: string): Promise<void> => {
        await nativeSkillInstallFilesystem.rename(source, target)
        if (target.includes('.orca-backup-')) {
          controller.abort()
        }
      }
    }

    const result = await installLocalSkillPackage(
      installInput(root, second, { filesystem: cancellingFilesystem, signal: controller.signal })
    )

    expect(result).toMatchObject({
      status: 'cancelled',
      failure: { category: 'cancelled', retryable: true }
    })
    expect(await readFile(join(root, 'skills', 'test-skill', 'SKILL.md'), 'utf8')).toContain(
      '# First'
    )
    await expect(lstat(join(root, 'state', 'journals'))).resolves.toBeDefined()
    expect(await readdir(join(root, 'state', 'journals'))).toEqual([])
  })
})
