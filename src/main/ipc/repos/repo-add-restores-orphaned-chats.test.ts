import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type * as FolderLink from '../../workspaces/catalog/imported-folder-project-link'
import type { Repo } from '../../../shared/repository/repo-types'
import { rekeyAgentSessionRecordWorkspaces } from '../../runtime/agent-session/records/agent-session-workspace-rekey'

const { chatHost, ipcHandlers } = vi.hoisted(() => {
  const chatHost: { current: unknown } = { current: null }
  const ipcHandlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
  return { chatHost, ipcHandlers }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
      ipcHandlers.set(channel, handler)
  },
  BrowserWindow: class {}
}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => chatHost.current
}))
vi.mock('../../runtime/events/repos-changed-notification', () => ({
  notifyReposChanged: () => undefined
}))
vi.mock('./repo-added-telemetry', () => ({ emitRepoAdded: () => undefined }))
vi.mock('../../workspaces/catalog/repo-git-remote-identity', () => ({
  detectGitRemoteIdentity: async () => null,
  readCurrentGitRemoteIdentity: async (repo: Repo) => repo
}))
// Keep the real rollback so a failed link still has to clean up the registration.
vi.mock('../../workspaces/catalog/imported-folder-project-link', async (importOriginal) => ({
  ...(await importOriginal<typeof FolderLink>()),
  linkImportedFolderToProject: async (_getStore: unknown, repo: Repo) => {
    // Fail only after the identity read a restore started by the add would also make.
    await readProjectIdentity(repo)
    await new Promise((resolve) => setImmediate(resolve))
    throw new Error('link failed')
  }
}))

import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { registerProjectHostSetupHandlers } from './project-host-setup-handlers'
import { registerRepoCreationHandlers } from './repo-creation-handlers'
import {
  beginProjectRemoval,
  readProjectIdentity,
  settledRemovedProjects
} from '../../runtime/repositories/removed-project-ledger'
import { restoreOrphanedChats } from '../../runtime/repositories/orphaned-chat-restore'

const OLD = '382f7d9d-4836-4375-9a02-529501637cc7'

/** One saved chat at `workspaceId`, rekeyed by the record store's real workspace rekey rule. */
function savedChatStore(workspaceId: string) {
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'chat-1' }))
  const records = new Map<string, AgentSessionRecord>([
    ['chat-1', { ...record, location: { ...record.location, workspaceId } }]
  ])
  return {
    readOnly: false,
    locations: () =>
      [...records.values()].map(({ location }) => ({
        workspaceId: location.workspaceId,
        workspaceKind: location.workspaceKind
      })),
    listRecords: (): AgentSessionRecord[] => [...records.values()],
    rekeyWorkspaceLocations: async (
      rekeys: Parameters<typeof rekeyAgentSessionRecordWorkspaces>[1]
    ): Promise<string[]> =>
      rekeyAgentSessionRecordWorkspaces(records, rekeys).map((entry) => entry.sessionId)
  }
}

/** The desktop Add project and Set up existing folder handlers over one store. */
function registerHandlers(store: Store): void {
  const window = new BrowserWindow()
  registerRepoCreationHandlers(window, store, () => undefined, ipcMain)
  registerProjectHostSetupHandlers(
    window,
    store,
    {
      enqueueRepositoryMetadata: () => undefined,
      resolveRepositoryMetadata: async () => false,
      proveOriginIsNotFork: async () => false
    },
    ipcMain
  )
}

describe('desktop re-add of a removed project (#40409)', () => {
  let sandbox = ''

  afterEach(async () => {
    chatHost.current = null
    ipcHandlers.clear()
    await closeTestStores()
    await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
  })

  it('a failed Set up existing folder leaves the chats on the tombstone; a later Add project moves them', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-readd-')))
    const dir = join(sandbox, 'project')
    await mkdir(dir)
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const chats = savedChatStore(`${OLD}::${dir}`)
    const shown = new Promise<string[]>((resolve) => {
      chatHost.current = { deps: { store: chats }, tabs: { rekeyWorkspaceLocations: resolve } }
    })
    beginProjectRemoval({ id: OLD, path: dir, kind: 'folder' })()
    registerHandlers(store)

    await expect(
      ipcHandlers.get('projectHostSetups:setupExistingFolder')?.(null, {
        projectId: 'project-1',
        hostId: 'local',
        path: dir,
        kind: 'folder'
      })
    ).rejects.toThrow('link failed')
    expect(store.getRepos()).toEqual([])
    expect(chats.locations()).toEqual([
      { workspaceId: `${OLD}::${dir}`, workspaceKind: 'git-worktree' }
    ])

    const add = () => ipcHandlers.get('repos:add')?.(null, { path: dir, kind: 'folder' })
    expect(await add()).toMatchObject({ alreadyExisted: false })
    const [repo] = store.getRepos()
    expect(await shown).toEqual(['chat-1'])
    expect(repo.id).not.toBe(OLD)
    // An editor shot removes the project it added, so a saved one must never be reported as new.
    expect(await add()).toMatchObject({ repo: { id: repo.id }, alreadyExisted: true })
    // A folder project's root id is `<repoId>::<path>`, which Orca records as a git-worktree location.
    expect(chats.locations()).toEqual([
      { workspaceId: `${repo.id}::${dir}`, workspaceKind: 'git-worktree' }
    ])
  })

  it('a Git project renamed behind a symlink and re-added gets its own chats back (#79529)', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-readd-')))
    const oldDir = join(sandbox, 'old-name')
    execFileSync('git', ['init', '-q', oldDir], { stdio: 'ignore' })
    const newDir = join(sandbox, 'new-name')
    await rename(oldDir, newDir)
    await symlink(newDir, oldDir, 'junction')
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const chats = savedChatStore(`${OLD}::${oldDir}`)
    const shown = new Promise<string[]>((resolve) => {
      chatHost.current = { deps: { store: chats }, tabs: { rekeyWorkspaceLocations: resolve } }
    })
    beginProjectRemoval({ id: OLD, path: oldDir, kind: 'git' })()
    await settledRemovedProjects({ id: OLD, path: oldDir, kind: 'git' })
    registerHandlers(store)

    await ipcHandlers.get('repos:add')?.(null, { path: newDir, kind: 'git' })
    const [repo] = store.getRepos()
    expect(await shown).toEqual(['chat-1'])
    expect(basename(repo.path)).toBe('new-name')
    expect(chats.locations()).toEqual([
      { workspaceId: `${repo.id}::${repo.path}`, workspaceKind: 'git-worktree' }
    ])
  })

  it('a folder swapped for another while the removal tears down inherits no chats', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-readd-')))
    const oldDir = join(sandbox, 'old-name')
    const newDir = join(sandbox, 'new-name')
    await mkdir(oldDir)
    const chats = savedChatStore(`${OLD}::${oldDir}`)
    chatHost.current = {
      deps: { store: chats },
      tabs: { rekeyWorkspaceLocations: () => undefined }
    }
    beginProjectRemoval({ id: OLD, path: oldDir, kind: 'folder' })()
    await settledRemovedProjects({ id: OLD, path: oldDir, kind: 'folder' })
    const finishTeardown = beginProjectRemoval({ id: OLD, path: oldDir, kind: 'folder' })
    await rename(oldDir, newDir)
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const repo: Repo = {
      id: 'new-repo',
      path: newDir,
      kind: 'folder',
      displayName: 'app',
      badgeColor: '',
      addedAt: 0
    }
    store.addRepo(repo)

    const restored = restoreOrphanedChats(store, repo)
    await readProjectIdentity(repo)
    await new Promise((resolve) => setImmediate(resolve))
    await rename(newDir, join(sandbox, 'moved-again'))
    await mkdir(newDir)
    finishTeardown()
    await restored
    expect(chats.locations()).toEqual([
      { workspaceId: `${OLD}::${oldDir}`, workspaceKind: 'git-worktree' }
    ])
  })
})
