import { existsSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discoverSkills } from '../discovery/skill-native-discovery'
import { WslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'
import { installLocalSkillPackage } from '../install/skill-install-transaction'
import { removeLocalSharedSkill } from '../managed-remove/skill-remove-transaction'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { listManagedSkillInstalls } from '../transaction-state/skill-install-provenance'
import { readHeldSkillReceipts } from './held-skill-receipts'
import {
  assertWindowsOwnsWslSkill,
  installHandingOverSkillReceipts
} from './wsl-host-skill-takeover'

const host = vi.hoisted(() => ({
  answer: async (_method: string): Promise<unknown> => undefined
}))
vi.mock('../../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: async (_root: string, _id: string, method: string) => ({
    ok: true,
    result: await host.answer(method)
  })
}))
vi.mock('../../runtime/environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => ''
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-registry', () => ({
  readWslHostDeployments: async () => ({
    deployments: [{ distro: 'Ubuntu', environmentId: 'ubuntu-host' }],
    fileUnreadable: false
  })
}))
// Both sides use one real folder, so its path stands for the UNC and the Linux spelling alike.
vi.mock('#shared/file-access/wsl-paths', async (original) => ({
  ...(await original<object>()),
  parseWslUncPath: (path: string) => ({ distro: 'Ubuntu', linuxPath: path })
}))
vi.mock('../../wsl/filesystem/wsl-path-blocked-distro', () => ({
  blockedWslDistroForPath: async () => null
}))

/** How often the WSL share says "not found" for a path that is there. */
const share = vi.hoisted(() => ({ falseMisses: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof FsPromises>()
  return {
    ...actual,
    lstat: (path: string) =>
      share.falseMisses-- > 0
        ? Promise.reject(Object.assign(new Error('not found'), { code: 'ENOENT' }))
        : actual.lstat(path)
  }
})

let root: string
let windows: string
let linux: string
let folder: string
let archivePath: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-skill-takeover-'))
  windows = join(root, 'windows')
  linux = join(root, 'linux')
  folder = join(root, '.agents', 'skills', 'test-skill')
  archivePath = join(root, 'skill.tar.gz')
  const source = join(root, 'source')
  await mkdir(source)
  await writeFile(
    join(source, 'SKILL.md'),
    '---\nname: test-skill\ndescription: Test skill\n---\n\n# Test\n'
  )
  await createSkillPackageArchive({
    sourceDirectory: source,
    archivePath,
    packageId: 'package',
    versionId: 'version',
    createdAt: '2026-08-11T12:00:00.000Z'
  })
  hostAnswers(false)
  share.falseMisses = 0
  vi.spyOn(WslSkillInstallFilesystem.prototype, 'inspectPaths').mockImplementation(
    async (paths) =>
      new Map(
        paths.map((path) => [
          path,
          { kind: existsSync(path) ? 'directory' : 'missing', realpath: null, mtimeMs: null }
        ])
      )
  )
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true })
})

const install = (stateDirectory: string, wslDistro?: string) =>
  installLocalSkillPackage({
    operationId: `install-${wslDistro ?? 'host'}`,
    archivePath,
    destinationRoot: join(root, '.agents', 'skills'),
    stateDirectory,
    scope: 'global',
    destinationIdentity: 'global',
    hostIdentity: 'machine',
    wslDistro
  })

function hostAnswers(installRunning: boolean, state?: 'missing'): void {
  host.answer = async (method) => {
    if (method === 'skills.cancelInstall') {
      return { cancelled: installRunning }
    }
    if (method === 'skills.discover') {
      return discoverSkills({ homeDir: root, includeCwd: false, refresh: true })
    }
    const installs = await listManagedSkillInstalls(linux)
    return installs.map((entry) => ({
      ...entry,
      ...(state ? { state } : {}),
      destination: { scope: 'global' }
    }))
  }
}

function hostGone(): void {
  host.answer = async () => {
    throw new Error('host gone')
  }
}

const handOver = (work: () => Promise<unknown>) =>
  installHandingOverSkillReceipts(
    {
      stateDirectory: windows,
      environmentId: 'ubuntu-host',
      operationId: 'handover',
      scope: 'global',
      names: ['test-skill']
    },
    work
  )

async function removeOnWindows(): Promise<string> {
  try {
    await assertWindowsOwnsWslSkill(windows, {}, 'Ubuntu', 'test-skill')
  } catch (error) {
    return error instanceof Error ? error.message : ''
  }
  const result = await removeLocalSharedSkill({
    operationId: 'remove',
    canonicalPath: folder,
    stateDirectory: windows,
    allowedProviderRoots: []
  })
  return result.status
}

// The folder's own path stands for its Linux spelling.
describe.skipIf(process.platform === 'win32')(
  'a WSL host takes over a skill installed from Windows',
  () => {
    it('keeps the folder on a Windows Remove when Orca stopped before dropping its receipt', async () => {
      await install(windows, 'Ubuntu')
      await handOver(async () => {
        await install(linux)
        hostGone()
      })

      expect(await removeOnWindows()).toBe('skill-removal-kept-for-wsl-host-unknown')
      hostAnswers(false)
      expect(await removeOnWindows()).toBe('skill-removal-kept-for-wsl-host-host-owns')
      expect(existsSync(folder)).toBe(true)
      expect(await readHeldSkillReceipts(windows)).toEqual([])
    })

    it('keeps the folder while the host may still be installing, and gives it back if it did not', async () => {
      await install(windows, 'Ubuntu')
      hostAnswers(true)
      await expect(handOver(() => Promise.reject(new Error('link lost')))).rejects.toThrow(
        'link lost'
      )

      expect(await removeOnWindows()).toBe('skill-removal-kept-for-wsl-host-unknown')
      expect(existsSync(folder)).toBe(true)
      hostAnswers(false)
      expect(await removeOnWindows()).toBe('removed')
      expect(existsSync(folder)).toBe(false)
    })

    it("keeps the folder when both already had a receipt, also with a link in an agent's folder", async () => {
      await install(windows, 'Ubuntu')
      await mkdir(join(root, '.codex', 'skills'), { recursive: true })
      await symlink(folder, join(root, '.codex', 'skills', 'test-skill'))
      await install(linux)

      expect(await removeOnWindows()).toBe('skill-removal-kept-for-wsl-host-host-owns')
      expect(existsSync(folder)).toBe(true)
    })

    it('keeps the folder when the host could not read it, until it is really gone', async () => {
      await install(windows, 'Ubuntu')
      await install(linux)
      hostAnswers(false, 'missing')

      expect(await removeOnWindows()).toBe('skill-removal-kept-for-wsl-host-unknown')
      const answer = host.answer
      host.answer = async (method) => {
        const result = await answer(method)
        share.falseMisses = 1
        return result
      }
      expect(await removeOnWindows()).toBe('skill-removal-kept-for-wsl-host-unknown')
      expect(existsSync(folder)).toBe(true)
      host.answer = answer
      await rm(folder, { recursive: true })
      expect(await removeOnWindows()).toBe('removed')
    })

    it.skipIf(process.getuid?.() === 0)(
      'refuses a Windows Remove while the receipt cannot be read',
      async () => {
        await install(windows, 'Ubuntu')
        await install(linux)
        const [name] = await readdir(join(windows, 'receipts'))
        await chmod(join(windows, 'receipts', name), 0o000)

        await expect(
          assertWindowsOwnsWslSkill(windows, {}, 'Ubuntu', 'test-skill')
        ).rejects.toMatchObject({
          reason: 'unknown',
          unreadableRecord: join(windows, 'receipts', name)
        })
      }
    )
  }
)
