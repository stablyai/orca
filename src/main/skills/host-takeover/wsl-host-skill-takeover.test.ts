import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

let root: string
let windows: string
let linux: string
let folder: string
let archivePath: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-skill-takeover-'))
  windows = join(root, 'windows')
  linux = join(root, 'linux')
  folder = join(root, 'skills', 'test-skill')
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
})
afterEach(() => rm(root, { recursive: true }))

const install = (stateDirectory: string, wslDistro?: string) =>
  installLocalSkillPackage({
    operationId: `install-${wslDistro ?? 'host'}`,
    archivePath,
    destinationRoot: join(root, 'skills'),
    stateDirectory,
    scope: 'global',
    destinationIdentity: 'global',
    hostIdentity: 'machine',
    wslDistro
  })

function hostAnswers(installRunning: boolean): void {
  host.answer = async (method) => {
    if (method === 'skills.cancelInstall') {
      return { cancelled: installRunning }
    }
    if (method === 'skills.discover') {
      return { skills: existsSync(folder) ? [{ directoryPath: folder }] : [] }
    }
    const installs = await listManagedSkillInstalls(linux)
    return installs.map((entry) => ({ ...entry, destination: { scope: 'global' } }))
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

describe('a WSL host takes over a skill installed from Windows', () => {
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

  it('keeps the folder when both already had a receipt', async () => {
    await install(windows, 'Ubuntu')
    await install(linux)

    expect(await removeOnWindows()).toBe('skill-removal-kept-for-wsl-host-host-owns')
    expect(existsSync(folder)).toBe(true)
  })
})
