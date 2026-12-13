import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { WslHostWindowsDriveRefusalError } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'

const drive = vi.hoisted(() => ({ root: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const { wslHostDriveMountInfo } = await import('../terminal/launch/wsl-host-drive-test-harness')
  const readFile = (...args: Parameters<typeof actual.readFile>) =>
    args[0] === '/proc/self/mountinfo'
      ? Promise.resolve(wslHostDriveMountInfo.text)
      : actual.readFile(...args)
  return { ...actual, default: { ...actual, readFile }, readFile }
})
vi.mock('../../repository-icons/repo-icon-autodetect', () => ({
  detectRepoLocalMetadata: async () => ({})
}))
vi.mock('../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: async () => undefined
}))
vi.mock('../../git/command-runner/host-routing/windows-host-git-environment', () => ({
  awaitWindowsHostGitEnvironmentReady: async () => undefined
}))

import { RuntimeRepositoryRegistrationController } from './runtime-repository-registration-controller'
import { RuntimeNestedRepoImport } from './runtime-nested-repo-import'
import { RuntimeRepositoryCloneController } from './runtime-repository-clone-controller'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'
import { RuntimeRepositorySettingsController } from './runtime-repository-settings-controller'
import { simulateWslHostDrive } from '../terminal/launch/wsl-host-drive-test-harness'

function fakeStore(initial: Repo[] = []) {
  const repos = [...initial]
  const fake = {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id),
    addRepo: (repo: Repo) => {
      repos.push(repo)
    },
    updateRepo: (repo: Repo, updates: Partial<Repo>) => Object.assign(repo, updates),
    getSettings: () => ({}),
    getProjectGroups: () => [{ id: 'group-1', name: 'Group', parentPath: drive.root }],
    createFolderWorkspace: vi.fn(),
    createProjectGroup: vi.fn(),
    moveProjectToGroup: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controllers under test reach only these members before the refusal or registration.
  return Object.assign(fake, { asStore: () => fake as unknown as RuntimeStore })
}

function gitRepo(id: string, path: string): Repo {
  return { id, path, displayName: 'repo', badgeColor: '#000', addedAt: 0, kind: 'git' }
}

const noopDeps = {
  invalidateResolvedWorktrees: () => undefined,
  invalidateWorktreeScan: () => undefined,
  notifyReposChanged: () => undefined
}

describe('WSL host Windows-drive guard exemption', () => {
  let store: ReturnType<typeof fakeStore>
  let restore: () => void
  beforeEach(async () => {
    drive.root = await realpath(await mkdtemp(join(tmpdir(), 'orca-mnt-c-')))
    restore = simulateWslHostDrive(drive.root)
    store = fakeStore()
  })
  afterEach(async () => {
    restore()
    await rm(drive.root, { recursive: true, force: true })
  })

  const registrations = (): RuntimeRepositoryRegistrationController =>
    new RuntimeRepositoryRegistrationController({ getStore: () => store.asStore(), ...noopDeps })

  it('adds an explicit agents-only folder on a Windows drive', async () => {
    const { repo } = await registrations().add(drive.root, 'folder', undefined, 'repo', {
      allowWindowsDrive: true
    })
    expect(repo).toMatchObject({ path: drive.root, kind: 'folder' })
    expect(store.getRepos()).toHaveLength(1)
  })

  it('adds the folder beside the same repository cloned into the distro', async () => {
    // The Windows C:\ entry lives in the desktop's own catalog; on the host only its clones can.
    const distroClone = gitRepo('clone', join(tmpdir(), 'home-clone', 'repo'))
    store = fakeStore([distroClone])
    const { repo } = await registrations().add(drive.root, 'folder', undefined, 'repo', {
      allowWindowsDrive: true
    })
    expect(repo.id).not.toBe('clone')
    expect(store.getRepos().map((entry) => entry.kind)).toEqual(['git', 'folder'])
  })

  it('refuses a Git project on a Windows drive even with the flag', async () => {
    await expect(
      registrations().add(drive.root, 'git', undefined, 'repo', { allowWindowsDrive: true })
    ).rejects.toBeInstanceOf(WslHostWindowsDriveRefusalError)
    expect(store.getRepos()).toHaveLength(0)
  })

  it('refuses a folder on a Windows drive without the flag', async () => {
    await expect(registrations().add(drive.root, 'folder')).rejects.toBeInstanceOf(
      WslHostWindowsDriveRefusalError
    )
    expect(store.getRepos()).toHaveLength(0)
  })

  it('keeps refusing at every other project site', async () => {
    const created = await registrations().create(drive.root, 'new-project', 'folder')
    expect(created).toMatchObject({ windowsDriveRefusal: { windowsPath: 'C:\\' } })

    const nested = new RuntimeNestedRepoImport({ getStore: () => store.asStore(), ...noopDeps })
    await expect(nested.scan(drive.root)).rejects.toBeInstanceOf(WslHostWindowsDriveRefusalError)
    await expect(
      nested.import({
        parentPath: drive.root,
        groupName: 'Group',
        projectPaths: [join(drive.root, 'a')],
        mode: 'group'
      })
    ).rejects.toBeInstanceOf(WslHostWindowsDriveRefusalError)

    const clones = new RuntimeRepositoryCloneController({
      getStore: () => store.asStore(),
      ...noopDeps
    })
    await expect(clones.clone('https://example.com/a/b.git', drive.root)).rejects.toBeInstanceOf(
      WslHostWindowsDriveRefusalError
    )

    const groups = new RuntimeProjectGroupController({
      getStore: () => store.asStore(),
      resolveRepo: async () => gitRepo('unused', drive.root),
      notifyReposChanged: () => undefined,
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: async () => undefined,
      acquireFileWatcherRemoval: async () => ({ finish: async () => undefined }),
      cleanupRemovedFolderWorkspaceState: () => undefined,
      emitWorktreeLifecycle: () => undefined
    })
    await expect(
      groups.createFolderWorkspace({ projectGroupId: 'group-1', folderPath: drive.root })
    ).rejects.toBeInstanceOf(WslHostWindowsDriveRefusalError)
    expect(store.createFolderWorkspace).not.toHaveBeenCalled()
    expect(store.getRepos()).toHaveLength(0)
  })

  it('never turns the Windows-drive folder into a Git project', async () => {
    const { repo: folder } = await registrations().add(drive.root, 'folder', undefined, 'repo', {
      allowWindowsDrive: true
    })
    const settings = new RuntimeRepositorySettingsController({
      getStore: () => store.asStore(),
      resolveRepo: async () => folder,
      forgetTerminalTopology: () => undefined,
      notifyWorktreesChanged: () => undefined,
      ...noopDeps
    })
    await expect(settings.update(folder.id, { kind: 'git' })).rejects.toBeInstanceOf(
      WslHostWindowsDriveRefusalError
    )
    expect(store.getRepo(folder.id)?.kind).toBe('folder')
  })
})
