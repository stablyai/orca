import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { nativeSkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import { installSharedSkill } from '../install/skill-installation'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { recoverPendingSkillTransactions } from '../transaction-state/skill-transaction-startup-recovery'
import { removeSharedSkillInstall } from './skill-managed-remove-request'
import { removeLocalSharedSkill } from './skill-remove-transaction'

const content = '---\nname: demo\ndescription: Demo\n---\n\n# Demo\n'

async function tempRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-skill-removal-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

async function createDemoArchive(root: string): Promise<string> {
  const source = join(root, 'source')
  const archivePath = join(root, 'demo.tar.gz')
  await mkdir(source)
  await writeFile(join(source, 'SKILL.md'), content)
  await createSkillPackageArchive({
    sourceDirectory: source,
    archivePath,
    packageId: 'package_1',
    versionId: 'version_1'
  })
  return archivePath
}

it('reinstalls a managed skill after cleanup stopped between backup deletions', async () => {
  const home = await tempRoot()
  const archivePath = await createDemoArchive(home)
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

it('removes its provider link when the home is a link and the provider root is outside it', async () => {
  const root = await tempRoot()
  const realHome = join(root, 'drive', 'users', 'me')
  const home = join(root, 'me')
  await mkdir(realHome, { recursive: true })
  await symlink(realHome, home, 'junction')
  const providerRoot = join(root, 'claude-config', 'skills')
  const installed = await installSharedSkill({
    operationId: 'install',
    archivePath: await createDemoArchive(root),
    homeDirectory: home,
    orcaStateDirectory: root,
    scope: 'global',
    destinationIdentity: 'global:test',
    hostIdentity: 'test',
    detectedProviders: ['claude'],
    providerRootOverrides: { claude: providerRoot }
  })
  expect(installed.status).toBe('installed')
  expect(await readdir(providerRoot)).toEqual(['demo'])

  const removed = await removeLocalSharedSkill({
    operationId: 'remove',
    stateDirectory: join(root, 'skill-installs'),
    canonicalPath: join(home, '.agents', 'skills', 'demo'),
    allowedProviderRoots: [providerRoot]
  })

  expect(removed.status).toBe('removed')
  expect(await readdir(providerRoot)).toEqual([])
})

it('removes a managed skill once per folder when agents share linked skills directories', async () => {
  const home = await tempRoot()
  const shared = join(home, '.agents', 'skills')
  const claude = join(home, '.claude', 'skills')
  const cursor = join(home, '.cursor', 'skills')
  const other = join(home, '.continue', 'skills')
  await mkdir(shared, { recursive: true })
  await mkdir(claude, { recursive: true })
  await mkdir(dirname(cursor))
  await symlink(claude, cursor, 'junction')
  await mkdir(join(home, '.kiro'))
  await symlink(shared, join(home, '.kiro', 'skills'), 'junction')
  const install = {
    operationId: 'install',
    archivePath: await createDemoArchive(home),
    homeDirectory: home,
    orcaStateDirectory: home,
    scope: 'global' as const,
    destinationIdentity: 'global:test',
    hostIdentity: 'test',
    detectedProviders: ['claude', 'cursor', 'continue', 'kiro']
  }
  expect((await installSharedSkill(install)).status).toBe('installed')
  expect(await readFile(join(cursor, 'demo', 'SKILL.md'), 'utf8')).toBe(content)
  expect(await readdir(other)).toEqual(['demo'])

  const removed = await removeSharedSkillInstall(
    { operationId: 'remove', name: 'demo', destination: { scope: 'global' } },
    {
      stateDirectory: home,
      authority: {
        environmentId: 'test',
        homeDirectory: home,
        resolveWorktree: async () => null,
        resolveFolderWorkspace: async () => null
      },
      detectProviders: async () => install.detectedProviders
    }
  )

  expect(removed.status).toBe('removed')
  expect(await readdir(shared)).toEqual([])
  expect(await readdir(claude)).toEqual([])
  expect(await readdir(other)).toEqual([])
  expect(await realpath(cursor)).toBe(claude)
  expect((await installSharedSkill({ ...install, operationId: 'retry' })).status).toBe('installed')
})
