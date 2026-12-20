import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { nativeSkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import { installSharedSkill } from '../install/skill-installation'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { recoverPendingSkillTransactions } from '../transaction-state/skill-transaction-startup-recovery'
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
