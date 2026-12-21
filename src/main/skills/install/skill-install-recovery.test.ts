import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSkillBundleArchive } from '../bundle-archive/skill-bundle-creation'
import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { extractSkillPackageArchive } from '../package-archive/skill-package-extraction'
import { readSkillPlacementRecoveryJournal } from '../provider-placement/skill-placement-recovery-journal'
import { createSkillPlacementTransaction } from '../provider-placement/skill-placement-transaction-controller'
import {
  readSkillInstallReceipt,
  writeSkillStateFile,
  type SkillInstallReceiptV1
} from '../transaction-state/skill-install-provenance'
import { recoverPendingSkillTransactions } from '../transaction-state/skill-transaction-startup-recovery'
import { installSkillBundle } from './skill-bundle-installation'
import {
  readSkillInstallRecoveryJournal,
  recoverSkillInstallTransaction,
  skillInstallJournalPath,
  skillInstallPathExists,
  type SkillInstallJournalV1
} from './skill-install-recovery'
import { installLocalSkillPackage } from './skill-install-transaction'

const roots: string[] = []

async function packageVersion(root: string, versionId: string, body: string) {
  const source = join(root, `source-${versionId}`)
  await mkdir(source)
  await writeFile(
    join(source, 'SKILL.md'),
    `---\nname: recovery-skill\ndescription: Recovery\n---\n\n${body}\n`
  )
  return createSkillPackageArchive({
    sourceDirectory: source,
    archivePath: join(root, `${versionId}.tar.gz`),
    packageId: 'package_1',
    versionId
  })
}

async function interruptedUpdate(phase: SkillInstallJournalV1['phase']): Promise<{
  root: string
  canonicalPath: string
  stateDirectory: string
  journal: SkillInstallJournalV1
}> {
  const root = await mkdtemp(join(tmpdir(), 'orca-skill-recovery-test-'))
  roots.push(root)
  const first = await packageVersion(root, 'version_1', '# First')
  const second = await packageVersion(root, 'version_2', '# Second')
  const destinationRoot = join(root, 'skills')
  const stateDirectory = join(root, 'state')
  const input = {
    operationId: 'install-first',
    archivePath: first.archivePath,
    destinationRoot,
    stateDirectory,
    scope: 'global' as const,
    destinationIdentity: 'global:test',
    hostIdentity: 'test',
    expectedPackageDigest: first.manifest.packageDigest
  }
  await installLocalSkillPackage(input)
  const canonicalPath = join(destinationRoot, 'recovery-skill')
  const previous = await readSkillInstallReceipt(stateDirectory, canonicalPath)
  if (!previous) {
    throw new Error('fixture receipt missing')
  }
  const extractionPath = join(destinationRoot, '.orca-skill-extract-recovery')
  const stagingPath = join(destinationRoot, '.recovery-skill.orca-staging-recovery')
  const backupPath = join(destinationRoot, '.recovery-skill.orca-backup-recovery')
  await extractSkillPackageArchive({
    archivePath: second.archivePath,
    destinationDirectory: extractionPath,
    expectedPackageDigest: second.manifest.packageDigest
  })
  await rename(join(extractionPath, 'skill'), stagingPath)
  await rename(canonicalPath, backupPath)
  await rename(stagingPath, canonicalPath)
  const receipt: SkillInstallReceiptV1 = {
    ...previous,
    versionId: second.manifest.versionId,
    packageDigest: second.manifest.packageDigest,
    archiveSha256: second.archiveSha256,
    previousVersionId: previous.versionId,
    installedAt: new Date().toISOString(),
    fileModes: second.manifest.files.map((file) => ({
      path: file.path,
      executable: file.executable
    }))
  }
  const journal: SkillInstallJournalV1 = {
    schemaVersion: 1,
    operation: 'install',
    phase,
    canonicalPath,
    extractionPath,
    stagingPath,
    backupPath,
    backupDigest: first.manifest.packageDigest,
    stagingFileModes: second.manifest.files,
    backupFileModes: first.manifest.files,
    receipt
  }
  await writeSkillStateFile(skillInstallJournalPath(stateDirectory, canonicalPath), journal)
  return { root, canonicalPath, stateDirectory, journal }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function createBundleRequest(root: string, versionId: string) {
  const sourceDirectory = join(root, `bundle-source-${versionId}`)
  await mkdir(sourceDirectory, { recursive: true })
  await writeFile(
    join(sourceDirectory, 'SKILL.md'),
    `---\nname: recovery-skill\ndescription: Recovery\n---\n\n# ${versionId}\n`
  )
  const archive = await createSkillBundleArchive({
    sources: [{ sourceDirectory, id: 'item_1' }],
    archivePath: join(root, `${versionId}.tar.gz`),
    packageId: 'package_1',
    versionId,
    bundleName: 'team-skills'
  })
  return {
    operationId: versionId,
    archivePath: archive.archivePath,
    packageId: archive.manifest.packageId,
    versionId,
    bundleDigest: archive.manifest.bundleDigest,
    selectedSkillIds: ['item_1'],
    homeDirectory: root,
    orcaStateDirectory: join(root, 'state'),
    scope: 'global' as const,
    hostIdentity: 'test',
    destinationIdentity: 'global:test',
    detectedProviders: ['codex', 'claude']
  }
}

function abortAfterRenamingCanonical(
  canonicalPath: string,
  controller: AbortController,
  afterOtherRename?: (source: string, target: string) => void
): SkillInstallFilesystem {
  return {
    ...nativeSkillInstallFilesystem,
    async rename(source, target) {
      await nativeSkillInstallFilesystem.rename(source, target)
      if (source === canonicalPath) {
        controller.abort()
        return
      }
      afterOtherRename?.(source, target)
    }
  }
}

const LOCAL_EDIT = '---\nname: recovery-skill\ndescription: Recovery\n---\n\n# local\n'

describe('skill install recovery', () => {
  it.each([
    { previous: 'receipt', local: '# first', replace: false, retryStatus: 'updated' },
    { previous: 'modified', local: '# local', replace: true, retryStatus: 'updated' },
    { previous: 'unowned', local: '# local', replace: true, retryStatus: 'installed' }
  ] as const)(
    'restores the $previous skill and allows retry after cancelling a bundle update',
    async ({ previous, local, replace, retryStatus }) => {
      const root = await mkdtemp(join(tmpdir(), 'orca-skill-bundle-cancel-'))
      roots.push(root)
      const canonicalPath = join(root, '.agents', 'skills', 'recovery-skill')
      const stateDirectory = join(root, 'state', 'skill-installs')
      await (previous === 'unowned'
        ? mkdir(canonicalPath, { recursive: true })
        : installSkillBundle(await createBundleRequest(root, 'first')))
      if (previous !== 'receipt') {
        await writeFile(join(canonicalPath, 'SKILL.md'), LOCAL_EDIT)
      }
      const update = {
        ...(await createBundleRequest(root, 'second')),
        ...(replace
          ? { conflictDecisions: new Map([['item_1', 'replace-and-discard-local' as const]]) }
          : {})
      }
      const controller = new AbortController()
      const cancelled = await installSkillBundle({
        ...update,
        signal: controller.signal,
        filesystem: abortAfterRenamingCanonical(canonicalPath, controller)
      })

      expect(cancelled.status).toBe('cancelled')
      expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain(local)
      expect(await readSkillInstallRecoveryJournal(stateDirectory, canonicalPath)).toBeNull()
      expect(await readSkillPlacementRecoveryJournal(stateDirectory, canonicalPath)).toBeNull()
      expect((await recoverPendingSkillTransactions(stateDirectory)).failures).toEqual([])
      const retry = await installSkillBundle({ ...update, operationId: 'retry' })
      expect(retry.skills[0].status).toBe(retryStatus)
      expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain('# second')
    }
  )

  it('retires the placement journal when cancelled right after placement prepare', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-skill-cancel-after-prepare-'))
    roots.push(root)
    const first = await packageVersion(root, 'version_1', '# First')
    const second = await packageVersion(root, 'version_2', '# Second')
    const destinationRoot = join(root, '.agents', 'skills')
    const stateDirectory = join(root, 'state', 'skill-installs')
    await mkdir(destinationRoot, { recursive: true })
    const input = {
      archivePath: second.archivePath,
      destinationRoot,
      stateDirectory,
      scope: 'global' as const,
      destinationIdentity: 'global:test',
      hostIdentity: 'test',
      expectedPackageDigest: second.manifest.packageDigest,
      conflictResolution: 'replace-and-discard-local' as const
    }
    await installLocalSkillPackage({
      ...input,
      operationId: 'install-first',
      archivePath: first.archivePath,
      expectedPackageDigest: first.manifest.packageDigest
    })
    const canonicalPath = join(destinationRoot, 'recovery-skill')
    await writeFile(join(canonicalPath, 'SKILL.md'), LOCAL_EDIT)
    const placementTransaction = () =>
      createSkillPlacementTransaction({
        stateDirectory,
        scope: 'global',
        homeDirectory: root,
        detectedProviders: ['codex', 'claude']
      })
    const placement = placementTransaction()
    const controller = new AbortController()
    const cancelled = await installLocalSkillPackage(
      { ...input, operationId: 'cancel-after-prepare', signal: controller.signal },
      {
        placementTransaction: {
          ...placement,
          async prepare(previous, receipt) {
            await placement.prepare(previous, receipt)
            controller.abort()
          }
        }
      }
    )

    expect(cancelled.status).toBe('cancelled')
    expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain('# local')
    expect(await readSkillInstallRecoveryJournal(stateDirectory, canonicalPath)).toBeNull()
    expect(await readSkillPlacementRecoveryJournal(stateDirectory, canonicalPath)).toBeNull()
    expect((await recoverPendingSkillTransactions(stateDirectory)).failures).toEqual([])
    const retry = await installLocalSkillPackage(
      { ...input, operationId: 'retry' },
      { placementTransaction: placementTransaction() }
    )
    expect(retry.status).toBe('updated')
    expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain('# Second')
  })

  it('completes a rollback replayed after the backup was restored and verifies staging first', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-skill-rollback-replay-'))
    roots.push(root)
    await installSkillBundle(await createBundleRequest(root, 'first'))
    const update = await createBundleRequest(root, 'second')
    const canonicalPath = join(root, '.agents', 'skills', 'recovery-skill')
    const stateDirectory = join(root, 'state', 'skill-installs')
    const controller = new AbortController()
    const cancelled = await installSkillBundle({
      ...update,
      signal: controller.signal,
      filesystem: abortAfterRenamingCanonical(canonicalPath, controller, (source, target) => {
        if (target === canonicalPath && source.includes('.orca-backup-')) {
          throw new Error('simulated-exit-after-backup-restore')
        }
      })
    })

    expect(cancelled.status).toBe('cancelled')
    const pendingJournal = await readSkillInstallRecoveryJournal(stateDirectory, canonicalPath)
    if (pendingJournal?.phase !== 'backup-created') {
      throw new Error('expected pending backup-created journal')
    }
    expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain('# first')
    const tamperedStagingFile = join(pendingJournal.stagingPath, 'tampered.md')
    await writeFile(tamperedStagingFile, 'local-bytes')
    await expect(recoverSkillInstallTransaction(stateDirectory, canonicalPath)).rejects.toThrow(
      'skill-install-recovery-conflict'
    )
    expect(await readFile(tamperedStagingFile, 'utf8')).toBe('local-bytes')
    await rm(tamperedStagingFile)

    expect((await recoverPendingSkillTransactions(stateDirectory)).failures).toEqual([])
    expect(await readSkillInstallRecoveryJournal(stateDirectory, canonicalPath)).toBeNull()
    expect(await readSkillPlacementRecoveryJournal(stateDirectory, canonicalPath)).toBeNull()
    await expect(readFile(join(pendingJournal.stagingPath, 'SKILL.md'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    const retry = await installSkillBundle({ ...update, operationId: 'retry' })
    expect(retry.skills[0].status).toBe('updated')
    expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain('# second')
  })

  it('publishes provenance for a placed destination that has no new receipt', async () => {
    const fixture = await interruptedUpdate('canonical-placed')

    await recoverSkillInstallTransaction(fixture.stateDirectory, fixture.canonicalPath)

    expect(
      (await readSkillInstallReceipt(fixture.stateDirectory, fixture.canonicalPath))?.versionId
    ).toBe('version_2')
    expect(await readFile(join(fixture.canonicalPath, 'SKILL.md'), 'utf8')).toContain('# Second')
    await expect(readFile(fixture.journal.backupPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      readFile(skillInstallJournalPath(fixture.stateDirectory, fixture.canonicalPath))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects journal paths outside the canonical parent without removing them', async () => {
    const fixture = await interruptedUpdate('canonical-placed')
    const outside = join(fixture.root, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'keep')
    await writeSkillStateFile(
      skillInstallJournalPath(fixture.stateDirectory, fixture.canonicalPath),
      {
        ...fixture.journal,
        backupPath: outside
      }
    )

    await expect(
      recoverSkillInstallTransaction(fixture.stateDirectory, fixture.canonicalPath)
    ).rejects.toThrow('skill-install-journal-invalid')
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('preserves a journal path whose bytes no longer match the recorded identity', async () => {
    const fixture = await interruptedUpdate('canonical-placed')
    await writeFile(join(fixture.journal.backupPath, 'local.md'), 'changed after crash')

    await expect(
      recoverSkillInstallTransaction(fixture.stateDirectory, fixture.canonicalPath)
    ).rejects.toThrow('skill-install-recovery-conflict')
    expect(await readFile(join(fixture.journal.backupPath, 'local.md'), 'utf8')).toBe(
      'changed after crash'
    )
  })

  it('checks path existence through filesystem.inspectPaths when provided', async () => {
    const remotePath = '/nonexistent-wsl-root/.agents/skills/recovery-skill'
    const remoteFilesystem: SkillInstallFilesystem = {
      ...nativeSkillInstallFilesystem,
      inspectPaths: async (paths) =>
        new Map(
          paths.map((path) => [
            path,
            {
              kind: path === remotePath ? ('directory' as const) : ('missing' as const),
              realpath: null,
              mtimeMs: null
            }
          ])
        )
    }

    expect(await skillInstallPathExists(remotePath, remoteFilesystem)).toBe(true)
    expect(await skillInstallPathExists(`${remotePath}-other`, remoteFilesystem)).toBe(false)
  })

  it('propagates filesystem.inspectPaths failures instead of returning false', async () => {
    const failingFilesystem: SkillInstallFilesystem = {
      ...nativeSkillInstallFilesystem,
      inspectPaths: async () => {
        throw new Error('wsl-inspect-timeout')
      }
    }

    await expect(
      skillInstallPathExists(
        '/nonexistent-wsl-root/.agents/skills/recovery-skill',
        failingFilesystem
      )
    ).rejects.toThrow('wsl-inspect-timeout')
  })
})
