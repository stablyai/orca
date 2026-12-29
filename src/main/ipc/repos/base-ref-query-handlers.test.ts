import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type * as WslGateModule from '../../wsl/discovery/wsl-background-distro-gate'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'

// Only the WSL running-state read is faked so blockedWslDistroForPath and guardWslUncPathAccess run for real.
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslGateModule>()),
  readWslDistroRunningState: async () => 'stopped'
}))

import { WslDistroStoppedError } from '../../wsl/filesystem/wsl-unc-access-gate'
import { registerBaseRefQueryHandlers } from './base-ref-query-handlers'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

async function createGitRepo(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-member-base-ref-'))
  tempDirs.push(root)
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: root })
  await execFileAsync('git', ['config', 'user.email', 'test@orca.local'], { cwd: root })
  await execFileAsync('git', ['config', 'user.name', 'Orca Test'], { cwd: root })
  await execFileAsync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: root })
  await execFileAsync('git', ['remote', 'add', 'origin', 'https://example.invalid/acme/app.git'], {
    cwd: root
  })
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root })
  await execFileAsync('git', ['update-ref', 'refs/remotes/origin/release/2.5', stdout.trim()], {
    cwd: root
  })
  return root
}

function createFakeStore(projects: Project[], repos: Repo[] = []): Store {
  const partial: Pick<Store, 'getProjects' | 'getRepos' | 'getRepo'> = {
    getProjects: () => projects,
    getRepos: () => repos,
    getRepo: (id) => repos.find((repo) => repo.id === id)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only exercises base-ref store lookups
  return partial as Store
}

function createFakeEvent(): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registerBaseRefQueryHandlers ignores the IPC event argument
  return {} as IpcMainInvokeEvent
}

afterEach(async () => {
  Object.defineProperty(process, 'platform', originalPlatform)
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('project member base ref queries', () => {
  it('reads a local sourcePath member and ignores renderer-supplied paths', async () => {
    const repoPath = await createGitRepo()
    const store = createFakeStore([
      {
        id: 'project-1',
        displayName: 'Demo',
        badgeColor: '#3b82f6',
        sourceRepoIds: [],
        createdAt: 1,
        updatedAt: 1,
        members: [{ id: 'member-1', kind: 'git', displayName: 'app', sourcePath: repoPath }]
      }
    ])
    const handlers = new Map<string, IpcHandleListener>()
    registerBaseRefQueryHandlers(store, {
      handle: (channel, handler) => {
        handlers.set(channel, handler)
      }
    })
    const event = createFakeEvent()

    await expect(
      handlers.get('projects:getMemberBaseRefDefault')!(event, {
        projectId: 'project-1',
        memberId: 'member-1',
        path: '/tmp/renderer-controlled-path'
      })
    ).resolves.toEqual({ defaultBaseRef: 'main', remoteCount: 1 })
    await expect(
      handlers.get('projects:searchMemberBaseRefDetails')!(event, {
        projectId: 'project-1',
        memberId: 'member-1',
        query: 'release/2.5'
      })
    ).resolves.toEqual([
      expect.objectContaining({
        refName: 'refs/remotes/origin/release/2.5'
      })
    ])
  })

  it('refuses unknown members, remote hosts, and remote-owned repo bindings', async () => {
    const repoPath = await createGitRepo()
    const sshRepo: Repo = {
      id: 'repo-ssh',
      path: repoPath,
      displayName: 'remote-app',
      badgeColor: '#3b82f6',
      addedAt: 1,
      connectionId: 'prod',
      executionHostId: 'ssh:prod'
    }
    const store = createFakeStore(
      [
        {
          id: 'project-1',
          displayName: 'Demo',
          badgeColor: '#3b82f6',
          sourceRepoIds: [],
          createdAt: 1,
          updatedAt: 1,
          members: [
            { id: 'member-local', kind: 'git', displayName: 'app', sourcePath: repoPath },
            {
              id: 'member-remote-source',
              kind: 'git',
              displayName: 'remote-source',
              sourcePath: repoPath,
              sourceHostId: 'runtime:env-1'
            },
            {
              id: 'member-ssh-repo',
              kind: 'git',
              displayName: 'remote-app',
              repoId: 'repo-ssh',
              sourcePath: repoPath
            },
            { id: 'member-folder', kind: 'folder', displayName: 'docs', sourcePath: repoPath }
          ]
        }
      ],
      [sshRepo]
    )
    const handlers = new Map<string, IpcHandleListener>()
    registerBaseRefQueryHandlers(store, {
      handle: (channel, handler) => {
        handlers.set(channel, handler)
      }
    })
    const event = createFakeEvent()

    await expect(
      handlers.get('projects:getMemberBaseRefDefault')!(event, {
        projectId: 'missing',
        memberId: 'member-local'
      })
    ).resolves.toEqual({ defaultBaseRef: null, remoteCount: 0 })
    await expect(
      handlers.get('projects:searchMemberBaseRefDetails')!(event, {
        projectId: 'project-1',
        memberId: 'member-local',
        query: 'main',
        hostId: 'ssh:prod'
      })
    ).resolves.toEqual([])
    await expect(
      handlers.get('projects:searchMemberBaseRefDetails')!(event, {
        projectId: 'project-1',
        memberId: 'member-local',
        query: 'main',
        hostId: 'runtime:env-1'
      })
    ).resolves.toEqual([])
    await expect(
      handlers.get('projects:getMemberBaseRefDefault')!(event, {
        projectId: 'project-1',
        memberId: 'member-remote-source'
      })
    ).resolves.toEqual({ defaultBaseRef: null, remoteCount: 0 })
    await expect(
      handlers.get('projects:getMemberBaseRefDefault')!(event, {
        projectId: 'project-1',
        memberId: 'member-ssh-repo'
      })
    ).resolves.toEqual({ defaultBaseRef: null, remoteCount: 0 })
    await expect(
      handlers.get('projects:searchMemberBaseRefDetails')!(event, {
        projectId: 'project-1',
        memberId: 'member-folder',
        query: 'main'
      })
    ).resolves.toEqual([])
  })

  it('refuses stopped WSL distros without waking them', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const store = createFakeStore([
      {
        id: 'project-wsl',
        displayName: 'WSL Demo',
        badgeColor: '#3b82f6',
        sourceRepoIds: [],
        createdAt: 1,
        updatedAt: 1,
        members: [
          {
            id: 'member-wsl',
            kind: 'git',
            displayName: 'api',
            sourcePath: '\\\\wsl.localhost\\Ubuntu-24.04\\home\\dev\\api'
          }
        ]
      }
    ])
    const broadcasted: [string, string][] = []
    const handlers = new Map<string, IpcHandleListener>()
    registerBaseRefQueryHandlers(
      store,
      {
        handle: (channel, handler) => {
          handlers.set(channel, handler)
        }
      },
      (distro, key) => {
        broadcasted.push([distro, key])
      }
    )
    const event = createFakeEvent()

    await expect(
      handlers.get('projects:getMemberBaseRefDefault')!(event, {
        projectId: 'project-wsl',
        memberId: 'member-wsl'
      })
    ).resolves.toEqual({
      defaultBaseRef: null,
      remoteCount: 0,
      refusedWslDistro: 'Ubuntu-24.04',
      refusedWslDistroState: 'stopped'
    })
    expect(broadcasted).toEqual([
      ['Ubuntu-24.04', 'member-base-ref-default:project-wsl:member-wsl']
    ])

    await expect(
      handlers.get('projects:searchMemberBaseRefDetails')!(event, {
        projectId: 'project-wsl',
        memberId: 'member-wsl',
        query: ''
      })
    ).rejects.toBeInstanceOf(WslDistroStoppedError)
  })
})
