import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import { rebaseWorkspaceSessionPathsForWorktree } from '../../persistence/tracking-repos/worktree-identity-path-rebase'
import { filesystemPathToFileUri } from '../../../shared/file-links/file-uri-path'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import { rebaseFolderWorkspaceSessionLaunchDirectories } from '../../runtime/session-tabs/chat/migrated-folder-workspace-rekey'
import { updateProjectHostSetupWithProvenKind } from './folder-repo-git-conversion'
import { RuntimeRepositorySettingsController } from '../../runtime/repositories/runtime-repository-settings-controller'
import { reconcilePendingProjectChatRelocations } from './relocated-project-chat-recovery'

const execFileAsync = promisify(execFile)

const { chatHost } = vi.hoisted(() => ({
  chatHost: { current: null as unknown }
}))

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => chatHost.current
}))

const NOW = 1_800_000_000_000
let opCounter = 0

function nextOpId(): string {
  opCounter += 1
  return `${NOW}-${String(opCounter).padStart(32, '0')}`
}

async function seedChat(
  chatStore: AgentSessionRecordStore,
  sessionId: string,
  location: AgentSessionExecutionLocation,
  launchDirectory?: string
): Promise<void> {
  await chatStore.reserveOwner({
    sessionId,
    location,
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: `spawn-${sessionId}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'test' },
    operation: { callerKey: 'test', operationId: nextOpId(), fingerprint: sessionId },
    now: NOW,
    ...(launchDirectory ? { launchDirectory } : {})
  })
}

async function initGitRepo(dir: string, remoteUrl?: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir })
  if (remoteUrl) {
    await execFileAsync('git', ['remote', 'add', 'origin', remoteUrl], { cwd: dir })
  }
}

describe('relocateProjectPath', () => {
  let sandbox = ''

  afterEach(async () => {
    chatHost.current = null
    await closeTestAgentSessionRecordStores()
    await closeTestStores()
    if (sandbox) {
      await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
      sandbox = ''
    }
  })

  it('relocates a renamed folder project with its workspaces, saved paths, and native chats', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-relocate-folder-')))
    const oldDir = join(sandbox, 'notes')
    const newDir = join(sandbox, 'notes-renamed')
    const siblingDir = join(sandbox, 'notes-2')
    await mkdir(join(oldDir, 'docs'), { recursive: true })
    await mkdir(siblingDir, { recursive: true })

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const repo: Repo = {
      id: 'repo-folder',
      path: oldDir,
      displayName: 'notes',
      badgeColor: '#146c54',
      kind: 'folder',
      addedAt: NOW
    }
    store.addRepo(repo)
    const setup = store.getProjectHostSetups().find((entry) => entry.repoId === repo.id)!
    const oldRootId = `${repo.id}::${oldDir}`
    const extraSuffix = '11111111-1111-4111-8111-111111111111'
    const oldExtraId = `${repo.id}::${oldDir}::workspace:${extraSuffix}`
    const newRootId = `${repo.id}::${newDir}`
    const newExtraId = `${repo.id}::${newDir}::workspace:${extraSuffix}`

    store.setWorktreeMeta(hostWorktreeTarget({ id: oldRootId, hostId: 'local' }), {
      displayName: 'Main notes',
      taskFolderRoot: join(oldDir, 'tasks'),
      taskFolderMembers: [
        {
          memberId: 'm-1',
          displayName: 'notes',
          kind: 'folder',
          sourcePath: oldDir,
          checkoutPath: join(oldDir, 'tasks', 'notes'),
          relativePath: 'notes'
        }
      ]
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: oldExtraId, hostId: 'local' }), {
      displayName: 'Scratchpad'
    })

    const oldFile = join(oldDir, 'docs', 'plan.md')
    const siblingFile = join(siblingDir, 'keep.md')
    const oldEditorId = ownedEditorFileId(oldFile, oldRootId, 'local')
    const session: WorkspaceSessionState = {
      activeRepoId: repo.id,
      activeWorktreeId: oldRootId,
      activeTabId: null,
      terminalLayoutsByTabId: {},
      tabsByWorktree: {
        [oldRootId]: [
          {
            id: 'term-1',
            ptyId: null,
            worktreeId: oldRootId,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW,
            startupCwd: join(oldDir, 'docs')
          }
        ]
      },
      openFilesByWorktree: {
        [oldRootId]: [
          {
            filePath: oldFile,
            relativePath: 'docs/plan.md',
            worktreeId: oldRootId,
            language: 'markdown'
          },
          {
            filePath: siblingFile,
            relativePath: '../notes-2/keep.md',
            worktreeId: oldRootId,
            language: 'markdown'
          }
        ]
      },
      activeFileIdByWorktree: { [oldRootId]: oldEditorId },
      markdownFrontmatterVisible: { [oldFile]: true },
      unifiedTabs: {
        [oldRootId]: [
          {
            id: oldEditorId,
            entityId: oldEditorId,
            groupId: 'g-1',
            worktreeId: oldRootId,
            contentType: 'editor',
            label: 'plan.md',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ]
      },
      tabGroups: {
        [oldRootId]: [
          {
            id: 'g-1',
            worktreeId: oldRootId,
            activeTabId: oldEditorId,
            tabOrder: [oldEditorId],
            recentTabIds: [oldEditorId]
          }
        ]
      },
      browserTabsByWorktree: {
        [oldRootId]: [
          {
            id: 'b-1',
            worktreeId: oldRootId,
            url: `${filesystemPathToFileUri(oldFile)}#top`,
            title: 'Preview',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: NOW
          },
          {
            id: 'b-2',
            worktreeId: oldRootId,
            url: 'https://example.com',
            title: 'Docs',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: NOW
          }
        ]
      }
    }
    store.setWorkspaceSession(session)

    const chatStore = await openTestAgentSessionRecordStore(join(sandbox, 'chats'), {
      hostId: 'local'
    })
    const rekeyedTabCalls: string[][] = []
    chatHost.current = {
      deps: { store: chatStore },
      tabs: { rekeyWorkspaceLocations: (ids: string[]) => rekeyedTabCalls.push(ids) }
    }
    await seedChat(
      chatStore,
      'chat-root',
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: oldRootId,
        workspaceKind: 'git-worktree'
      },
      join(oldDir, 'docs')
    )
    await seedChat(
      chatStore,
      'chat-extra',
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: oldExtraId,
        workspaceKind: 'git-worktree'
      },
      oldDir
    )
    await seedChat(
      chatStore,
      'chat-sibling-cwd',
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: oldRootId,
        workspaceKind: 'git-worktree'
      },
      siblingDir
    )

    await rename(oldDir, newDir)

    const notifiedRenames: [string, string, string][] = []
    const result = await updateProjectHostSetupWithProvenKind(
      store,
      (args) => store.updateProjectHostSetup(args),
      { setupId: setup.id, hostId: 'local', updates: { path: newDir } },
      true,
      (repoId, oldId, newId) => notifiedRenames.push([repoId, oldId, newId])
    )

    expect(result?.repo?.id).toBe(repo.id)
    expect(result?.repo?.path).toBe(newDir)
    expect(result?.setup.path).toBe(newDir)
    expect(store.getRepo(repo.id)?.path).toBe(newDir)

    const movedMeta = store.getWorktreeMetaForHost(newRootId, 'local')
    expect(movedMeta?.displayName).toBe('Main notes')
    expect(movedMeta?.taskFolderRoot).toBe(join(newDir, 'tasks'))
    expect(movedMeta?.taskFolderMembers?.[0]?.sourcePath).toBe(newDir)
    expect(movedMeta?.taskFolderMembers?.[0]?.checkoutPath).toBe(join(newDir, 'tasks', 'notes'))
    expect(store.getWorktreeMetaForHost(newExtraId, 'local')?.displayName).toBe('Scratchpad')

    const movedSession = store.getWorkspaceSession()
    const newFile = join(newDir, 'docs', 'plan.md')
    const newEditorId = ownedEditorFileId(newFile, newRootId, 'local')
    expect(movedSession.activeWorktreeId).toBe(newRootId)
    expect(movedSession.tabsByWorktree[newRootId]?.[0]?.startupCwd).toBe(join(newDir, 'docs'))
    expect(movedSession.openFilesByWorktree?.[newRootId]?.map((entry) => entry.filePath)).toEqual([
      newFile,
      siblingFile
    ])
    expect(movedSession.activeFileIdByWorktree?.[newRootId]).toBe(newEditorId)
    expect(movedSession.markdownFrontmatterVisible).toEqual({ [newFile]: true })
    expect(movedSession.unifiedTabs?.[newRootId]?.[0]).toMatchObject({
      id: newEditorId,
      entityId: newEditorId
    })
    expect(movedSession.tabGroups?.[newRootId]?.[0]).toMatchObject({
      activeTabId: newEditorId,
      tabOrder: [newEditorId],
      recentTabIds: [newEditorId]
    })
    expect(movedSession.browserTabsByWorktree?.[newRootId]?.map((entry) => entry.url)).toEqual([
      `${filesystemPathToFileUri(newFile)}#top`,
      'https://example.com'
    ])

    expect(chatStore.getRecord('chat-root')?.location.workspaceId).toBe(newRootId)
    expect(chatStore.getRecord('chat-root')?.launchDirectory).toBe(join(newDir, 'docs'))
    expect(chatStore.getRecord('chat-extra')?.location.workspaceId).toBe(newExtraId)
    expect(chatStore.getRecord('chat-extra')?.launchDirectory).toBe(newDir)
    expect(chatStore.getRecord('chat-sibling-cwd')?.location.workspaceId).toBe(newRootId)
    expect(chatStore.getRecord('chat-sibling-cwd')?.launchDirectory).toBe(siblingDir)
    expect(rekeyedTabCalls.flat().toSorted()).toEqual([
      'chat-extra',
      'chat-root',
      'chat-sibling-cwd'
    ])
    expect(notifiedRenames).toContainEqual([repo.id, oldRootId, newRootId])
    expect(notifiedRenames).toContainEqual([repo.id, oldExtraId, newExtraId])
  })

  it('keeps all editor drafts when a blocked file would cause a second collision', () => {
    const from = 'repo::/base/old'
    const to = 'repo::/base'
    const paths = ['/base/old/old/a.ts', '/base/old/a.ts', '/base/a.ts', '/base/old/b.ts']
    const original: WorkspaceSessionState = {
      activeRepoId: 'repo',
      activeWorktreeId: to,
      activeTabId: null,
      terminalLayoutsByTabId: {},
      tabsByWorktree: {},
      openFilesByWorktree: {
        [to]: paths.map((filePath, i) => ({
          filePath,
          relativePath: filePath,
          worktreeId: to,
          language: 'typescript',
          dirtyDraftContent: `draft-${i}`
        }))
      },
      activeFileIdByWorktree: { [to]: 'editor::/base/old/b.ts' }
    }
    const result = rebaseWorkspaceSessionPathsForWorktree(original, to, '/base/old', '/base', from)
    expect(
      result?.openFilesByWorktree?.[to]?.map(({ filePath, dirtyDraftContent }) => [
        filePath,
        dirtyDraftContent
      ])
    ).toEqual([
      ['/base/old/old/a.ts', 'draft-0'],
      ['/base/old/a.ts', 'draft-1'],
      ['/base/a.ts', 'draft-2'],
      ['/base/b.ts', 'draft-3']
    ])
    expect(result?.activeFileIdByWorktree?.[to]).toBe('editor::/base/b.ts')
  })

  it('validates Git repository identity and relocates a moved Git repository with its chats', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-relocate-git-')))
    const oldDir = join(sandbox, 'app')
    const newDir = join(sandbox, 'app-moved')
    const plainDir = join(sandbox, 'not-git')
    const otherGitDir = join(sandbox, 'other-repo')
    const noRemoteDir = join(sandbox, 'no-remote')
    await initGitRepo(oldDir, 'https://github.com/acme/app.git')
    await mkdir(join(oldDir, 'sub'), { recursive: true })
    await mkdir(plainDir, { recursive: true })
    await initGitRepo(otherGitDir, 'https://github.com/acme/different.git')
    await initGitRepo(noRemoteDir)

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const repo: Repo = {
      id: 'repo-git',
      path: oldDir,
      displayName: 'app',
      badgeColor: '#146c54',
      kind: 'git',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/app',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/acme/app.git'
      },
      addedAt: NOW
    }
    store.addRepo(repo)
    const setup = store.getProjectHostSetups().find((entry) => entry.repoId === repo.id)!
    const oldRootId = `${repo.id}::${oldDir}`
    const newRootId = `${repo.id}::${newDir}`

    const chatStore = await openTestAgentSessionRecordStore(join(sandbox, 'chats'), {
      hostId: 'local'
    })
    chatHost.current = {
      deps: { store: chatStore },
      tabs: { rekeyWorkspaceLocations: () => undefined }
    }
    await seedChat(
      chatStore,
      'git-repo-chat',
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: oldRootId,
        workspaceKind: 'git-worktree'
      },
      oldDir
    )

    await rename(oldDir, newDir)

    const relocate = (destination: string) =>
      updateProjectHostSetupWithProvenKind(
        store,
        (args) => store.updateProjectHostSetup(args),
        { setupId: setup.id, hostId: 'local', updates: { path: destination } },
        true,
        () => undefined
      )

    await expect(relocate(plainDir)).rejects.toThrow(/not a Git repository/)
    await expect(relocate(join(newDir, 'sub'))).rejects.toThrow(/subdirectory/)
    await expect(relocate(otherGitDir)).rejects.toThrow(/different Git repository/)
    await expect(relocate(noRemoteDir)).rejects.toThrow(/could not be verified/)
    expect(store.getRepo(repo.id)?.path).toBe(oldDir)
    expect(chatStore.getRecord('git-repo-chat')?.location.workspaceId).toBe(oldRootId)

    const failedWrite = vi
      .spyOn(chatStore, 'rekeyWorkspaceLocations')
      .mockRejectedValueOnce(new Error('journal write failed'))
    await expect(relocate(newDir)).rejects.toThrow(/chat migration is incomplete/)
    failedWrite.mockRestore()

    const originalCheckout = join(sandbox, 'original-checkout')
    await rename(newDir, originalCheckout)
    await rename(otherGitDir, newDir)
    await reconcilePendingProjectChatRelocations(store, async () => undefined)
    expect(store.getRepo(repo.id)?.pendingChatRelocation?.fromRoot).toBe(oldDir)
    expect(chatStore.getRecord('git-repo-chat')?.location.workspaceId).toBe(oldRootId)
    await expect(relocate(newDir)).rejects.toThrow(/different Git repository/)

    await rename(newDir, otherGitDir)
    await rename(originalCheckout, newDir)

    const result = await relocate(newDir)
    expect(result?.repo?.path).toBe(newDir)
    expect(chatStore.getRecord('git-repo-chat')?.location.workspaceId).toBe(newRootId)
    expect(chatStore.getRecord('git-repo-chat')?.launchDirectory).toBe(newDir)
  })

  it('keeps a failed chat move retryable after the profile is reopened', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-relocate-retry-')))
    const oldDir = join(sandbox, 'before')
    const newDir = sandbox
    const dataFile = join(sandbox, 'profile', 'data.json')
    const chatsPath = join(sandbox, 'chats')
    await mkdir(join(oldDir, 'sub'), { recursive: true })
    let store = createSqliteTestStore(Store, { dataFile })
    const repo: Repo = {
      id: 'retry',
      path: oldDir,
      displayName: 'retry',
      badgeColor: '#000',
      kind: 'folder',
      addedAt: NOW
    }
    store.addRepo(repo)
    const setup = store.getProjectHostSetups().find((entry) => entry.repoId === repo.id)!
    const priorWorkspace = `retry::${oldDir}`
    const oldPin = join(oldDir, 'before', 'historical')
    const newPin = join(newDir, 'before', 'historical')
    const oldChatOnlyWorkspace = `retry::${oldPin}`
    const newChatOnlyWorkspace = `retry::${newPin}`
    const chatStore = await openTestAgentSessionRecordStore(chatsPath, { hostId: 'local' })
    const location: AgentSessionExecutionLocation = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: priorWorkspace,
      workspaceKind: 'git-worktree'
    }
    await seedChat(chatStore, 'chat-move-me', location, join(oldDir, 'sub'))
    await seedChat(chatStore, 'outside-pin', location, sandbox)
    await seedChat(
      chatStore,
      'chat-only',
      { ...location, workspaceId: oldChatOnlyWorkspace },
      oldPin
    )
    await rename(join(oldDir, 'sub'), join(newDir, 'sub'))
    await rm(oldDir, { recursive: true })
    let activeChats = chatStore
    const notifications: [string, string][] = []
    const relocate = () =>
      updateProjectHostSetupWithProvenKind(
        store,
        (args) => store.updateProjectHostSetup(args),
        { setupId: setup.id, hostId: 'local', updates: { path: newDir } },
        false,
        (_id, oldId, newId) => notifications.push([oldId, newId]),
        async () => {
          chatHost.current = {
            deps: { store: activeChats },
            tabs: { rekeyWorkspaceLocations: () => undefined }
          }
        }
      )

    const failure = vi
      .spyOn(chatStore, 'rekeyWorkspaceLocations')
      .mockRejectedValueOnce(new Error('journal write failed'))
    await expect(relocate()).rejects.toThrow(/chat migration is incomplete/)
    expect(notifications).toEqual([])
    expect(chatStore.getRecord('chat-move-me')?.location.workspaceId).toBe(priorWorkspace)
    failure.mockRestore()
    await closeTestStores()
    chatHost.current = null
    await closeTestAgentSessionRecordStores()
    store = createSqliteTestStore(Store, { dataFile })
    expect(store.getRepo(repo.id)?.pendingChatRelocation?.fromRoot).toBe(oldDir)
    expect(() => store.removeProjectForHost(repo)).toThrow(/Finish native chat migration/)
    let shellsStopped = 0
    const noop = () => undefined
    const settings = new RuntimeRepositorySettingsController({
      getStore: () => store,
      resolveRepo: async () => repo,
      forgetTerminalTopology: noop,
      stopProjectTerminals: async () => {
        shellsStopped += 1
      },
      invalidateResolvedWorktrees: noop,
      invalidateWorktreeScan: noop,
      notifyReposChanged: noop,
      notifyWorktreesChanged: noop
    })
    await expect(settings.remove(repo)).rejects.toThrow(/Finish native chat migration/)
    expect(shellsStopped).toBe(0)
    const reopenedChats = await openTestAgentSessionRecordStore(chatsPath, { hostId: 'local' })
    activeChats = reopenedChats

    const flush = store.flushPendingOrThrowAsync.bind(store)
    const catalogFailure = vi.spyOn(store, 'flushPendingOrThrowAsync')
    catalogFailure.mockImplementation(async (options) => {
      if (!store.getRepo(repo.id)?.pendingChatRelocation) {
        throw new Error('clearing the recovery marker failed')
      }
      await flush(options)
    })
    await expect(relocate()).rejects.toThrow(/chat migration is incomplete/)
    catalogFailure.mockRestore()
    expect(reopenedChats.getRecord('chat-only')?.location.workspaceId).toBe(newChatOnlyWorkspace)
    expect(store.getRepo(repo.id)?.pendingChatRelocation?.pairs).toContainEqual({
      oldId: oldChatOnlyWorkspace,
      newId: newChatOnlyWorkspace
    })
    expect(notifications).toEqual([])

    await expect(relocate()).resolves.toMatchObject({ repo: { path: newDir } })
    expect(reopenedChats.getRecord('chat-move-me')?.location.workspaceId).toBe(`retry::${newDir}`)
    expect(reopenedChats.getRecord('chat-move-me')?.launchDirectory).toBe(join(newDir, 'sub'))
    expect(reopenedChats.getRecord('outside-pin')?.launchDirectory).toBe(sandbox)
    expect(reopenedChats.getRecord('chat-only')).toMatchObject({
      location: { workspaceId: newChatOnlyWorkspace },
      launchDirectory: newPin
    })
    expect(notifications).toContainEqual([oldChatOnlyWorkspace, newChatOnlyWorkspace])
    await closeTestStores()
    store = createSqliteTestStore(Store, { dataFile })
    expect(store.getRepo(repo.id)?.pendingChatRelocation).toBeUndefined()
  })

  it('refuses invalid relocations without mutating state and permits relocating from a symlinked old path', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-relocate-guards-')))
    const oldDir = join(sandbox, 'proj-a')
    const newDir = join(sandbox, 'proj-a-moved')
    const existingOther = join(sandbox, 'proj-b')
    const symlinkToOther = join(sandbox, 'proj-b-link')
    await mkdir(oldDir, { recursive: true })
    await mkdir(newDir, { recursive: true })
    await mkdir(existingOther, { recursive: true })
    await symlink(existingOther, symlinkToOther)

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const repoA: Repo = {
      id: 'repo-a',
      path: oldDir,
      displayName: 'proj-a',
      badgeColor: '#146c54',
      kind: 'folder',
      addedAt: NOW
    }
    store.addRepo(repoA)
    store.addRepo({
      id: 'repo-b',
      path: existingOther,
      displayName: 'proj-b',
      badgeColor: '#2563eb',
      kind: 'folder',
      addedAt: NOW
    })
    const setupA = store.getProjectHostSetups().find((entry) => entry.repoId === repoA.id)!

    await expect(
      updateProjectHostSetupWithProvenKind(
        store,
        (args) => store.updateProjectHostSetup(args),
        { setupId: setupA.id, hostId: 'local', updates: { path: newDir, displayName: 'nope' } },
        true,
        () => undefined
      )
    ).rejects.toThrow(/separately/)

    await expect(
      updateProjectHostSetupWithProvenKind(
        store,
        (args) => store.updateProjectHostSetup(args),
        { setupId: setupA.id, hostId: 'local', updates: { path: newDir } },
        true,
        () => undefined
      )
    ).rejects.toThrow(/still exists/)

    await rm(oldDir, { recursive: true, force: true })
    await expect(
      updateProjectHostSetupWithProvenKind(
        store,
        (args) => store.updateProjectHostSetup(args),
        { setupId: setupA.id, hostId: 'local', updates: { path: symlinkToOther } },
        true,
        () => undefined
      )
    ).rejects.toThrow(/already registered/)
    expect(store.getRepo(repoA.id)?.path).toBe(oldDir)

    // Old path replaced by a symlink pointing at the new destination is allowed.
    await symlink(newDir, oldDir)
    const relocated = await updateProjectHostSetupWithProvenKind(
      store,
      (args) => store.updateProjectHostSetup(args),
      { setupId: setupA.id, hostId: 'local', updates: { path: newDir } },
      true,
      () => undefined
    )
    expect(relocated?.repo?.path).toBe(newDir)
  })

  it('rebases pinned launch directories when a standalone folder workspace path changes', async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-relocate-fw-')))
    const chatStore = await openTestAgentSessionRecordStore(join(sandbox, 'chats'), {
      hostId: 'local'
    })
    const rekeyed: string[][] = []
    chatHost.current = {
      deps: { store: chatStore },
      tabs: { rekeyWorkspaceLocations: (ids: string[]) => rekeyed.push(ids) }
    }
    await seedChat(
      chatStore,
      'folder-workspace-chat',
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'folder:fw-1',
        workspaceKind: 'folder'
      },
      '/projects/old-docs/sub'
    )

    await rebaseFolderWorkspaceSessionLaunchDirectories({
      folderWorkspaceId: 'fw-1',
      executionHostId: 'local',
      fromRoot: '/projects/old-docs',
      toRoot: '/projects/new-docs'
    })

    expect(chatStore.getRecord('folder-workspace-chat')?.location.workspaceId).toBe('folder:fw-1')
    expect(chatStore.getRecord('folder-workspace-chat')?.launchDirectory).toBe(
      '/projects/new-docs/sub'
    )
    expect(rekeyed).toEqual([['folder-workspace-chat']])
  })
})
