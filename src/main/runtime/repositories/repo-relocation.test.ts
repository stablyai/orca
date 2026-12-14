// @orca-isolated-worker -- Owns a test SQLite journal worker bundle and real Git sandboxes.
import { buildSync } from 'esbuild'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { getHistorySessionDirName } from '../../daemon/history/storage/history-paths'
import { getDaemonHistoryDir } from '../../daemon/launch/daemon-launch-paths'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-host-database'
import { closeTestStores, readPersistedState } from '../../persistence/persistence-test-harness'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import { getHistoryRoot, getHistoryRootWsl } from '../../pty/history/terminal-history-paths'
import Database from '../../sqlite/sync-database'
import { closeTestAgentSessionRecordStores } from '../agent-session/records/agent-session-record-store-test-harness'
import { retireAgentSessionRecordStore } from '../agent-session/records/agent-session-record-store-slot'
import {
  setupRuntime,
  initGitRepo,
  seedPhysicalWorkspace,
  registerAlias
} from './repo-relocation-test-harness'

vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

vi.mock(import('../../worker-threads/worker-thread-entry-path'), async (load) => {
  const paths = await load()
  return {
    ...paths,
    resolveWorkerThreadEntryPath(layout, name) {
      if (name !== 'repo-relocation-history-worker-entry.js') {
        return paths.resolveWorkerThreadEntryPath(layout, name)
      }
      const outfile = join(sandbox, name)
      buildSync({
        entryPoints: [
          resolve('src/main/runtime/repositories/repo-relocation-history-worker-entry.ts')
        ],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        logLevel: 'silent'
      })
      return outfile
    }
  }
})

let sandbox: string
let previousAppEnvironment: AppEnvironment | null = null

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-repo-relocate-')))
  previousAppEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
  const userDataDir = join(sandbox, 'user-data')
  setAppEnvironment({
    getPath: (name) => (name === 'userData' ? userDataDir : sandbox),
    getAppPath: () => sandbox,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(async () => {
  await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
  await closeTestAgentSessionRecordStores()
  await closeTestStores()
  if (previousAppEnvironment) {
    setAppEnvironment(previousAppEnvironment)
    previousAppEnvironment = null
  }
  await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
})

describe('repo.relocate', () => {
  it('relocates a moved Git repo across stores, histories, journal, and linked worktrees', async () => {
    const oldRepoPath = join(sandbox, 'old-parent', 'my-app')
    const newRepoPath = join(sandbox, 'new-parent', 'nested', 'my-app')
    const linkedWt = join(oldRepoPath, 'linked-wt')
    await initGitRepo(oldRepoPath, 'initial', 'https://github.com/acme/my-app.git')
    await mkdir(join(oldRepoPath, 'packages'), { recursive: true })
    await mkdir(join(oldRepoPath, 'docs'), { recursive: true })
    await writeFile(join(oldRepoPath, 'docs', 'guide.md'), '# Guide\n')
    await gitExecFileAsync(['worktree', 'add', '-b', 'feat-wt', linkedWt], { cwd: oldRepoPath })

    const { dataFile, journalDir, store, recordStore, seedChat, call } = await setupRuntime(sandbox)

    expect(await call('repo.add', { path: oldRepoPath, kind: 'git' })).toMatchObject({ ok: true })
    const [repo] = store.getRepos()
    const stayed = composeWorktreeId(repo.id, linkedWt)
    store.setWorktreeMeta(hostWorktreeTarget({ id: stayed, hostId: 'local' }), {
      displayName: 'Stayed',
      instanceId: 'stayed'
    })
    const oldWorktreeId = composeWorktreeId(repo.id, oldRepoPath)
    const newWorktreeId = composeWorktreeId(repo.id, newRepoPath)

    store.updateRepo(repo, {
      worktreeBasePath: join(oldRepoPath, '.worktrees'),
      externalWorktreeInboxBaselinePaths: [join(oldRepoPath, 'ext-base')],
      importedExternalWorktreePaths: [linkedWt],
      customWorktreeVisibilitySources: [{ id: 'src-1', rootPath: join(oldRepoPath, 'vis-src') }]
    })

    const oldReadme = join(oldRepoPath, 'README.md')
    const newReadme = join(newRepoPath, 'README.md')
    const oldGuide = join(oldRepoPath, 'docs', 'guide.md')
    const newGuide = join(newRepoPath, 'docs', 'guide.md')
    const oldPtyId = `${oldWorktreeId}@@pty-1`
    const newPtyId = `${newWorktreeId}@@pty-1`

    store.setWorktreeMeta(hostWorktreeTarget({ id: oldWorktreeId, hostId: 'local' }), {
      displayName: 'Main Workspace',
      instanceId: 'inst-1',
      diffComments: [
        {
          id: 'dc-1',
          worktreeId: oldWorktreeId,
          filePath: 'README.md',
          lineNumber: 1,
          body: 'Note',
          createdAt: 1,
          side: 'modified'
        }
      ]
    })

    store.setWorkspaceSession(
      {
        ...store.getWorkspaceSession('local'),
        activeWorktreeId: oldWorktreeId,
        tabsByWorktree: {
          [oldWorktreeId]: [
            {
              id: 'tab-1',
              worktreeId: oldWorktreeId,
              title: 'zsh',
              ptyId: oldPtyId,
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1,
              startupCwd: join(oldRepoPath, 'packages')
            }
          ]
        },
        openFilesByWorktree: {
          [oldWorktreeId]: [
            {
              filePath: oldReadme,
              relativePath: 'README.md',
              worktreeId: oldWorktreeId,
              language: 'markdown'
            }
          ]
        },
        activeFileIdByWorktree: { [oldWorktreeId]: oldReadme },
        unifiedTabs: {
          [oldWorktreeId]: [
            {
              id: oldReadme,
              entityId: oldReadme,
              groupId: 'grp-1',
              worktreeId: oldWorktreeId,
              contentType: 'editor',
              label: 'README.md',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            },
            {
              id: 'tab-chat-1',
              entityId: 'session-chat-1',
              groupId: 'grp-1',
              worktreeId: oldWorktreeId,
              contentType: 'agent-session',
              agentSessionAgent: 'claude',
              label: 'Claude',
              customLabel: null,
              color: null,
              sortOrder: 1,
              createdAt: 2
            }
          ]
        },
        tabGroups: {
          [oldWorktreeId]: [
            {
              id: 'grp-1',
              worktreeId: oldWorktreeId,
              activeTabId: oldReadme,
              tabOrder: [oldReadme, 'tab-chat-1'],
              recentTabIds: ['tab-chat-1', oldReadme]
            }
          ]
        },
        markdownFrontmatterVisible: { [oldReadme]: true },
        browserTabsByWorktree: {
          [oldWorktreeId]: [
            {
              id: 'bw-1',
              worktreeId: oldWorktreeId,
              url: '',
              title: 'Doc',
              loading: false,
              faviconUrl: null,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: 1,
              docLocation: { kind: 'workspace-doc', worktreeId: oldWorktreeId, filePath: oldGuide }
            }
          ]
        },
        browserPagesByWorkspace: {
          'bw-1': [
            {
              id: 'bp-1',
              workspaceId: 'bw-1',
              worktreeId: oldWorktreeId,
              url: '',
              title: 'Doc',
              loading: false,
              faviconUrl: null,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: 1,
              docLocation: { kind: 'workspace-doc', worktreeId: oldWorktreeId, filePath: oldGuide },
              convertedFrom: {
                kind: 'workspace-doc',
                docLocation: {
                  kind: 'workspace-doc',
                  worktreeId: oldWorktreeId,
                  filePath: oldReadme
                }
              }
            }
          ]
        }
      },
      'local'
    )

    const now = Date.UTC(2026, 0, 1)
    store.createAutomation({
      name: 'Nightly check',
      prompt: 'Status',
      agentId: 'claude',
      projectId: repo.id,
      workspaceMode: 'existing',
      workspaceId: oldWorktreeId,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: now,
      enabled: true
    })

    await seedChat(1, oldWorktreeId, join(oldRepoPath, 'packages'))

    const oldDaemonDir = join(getDaemonHistoryDir(), getHistorySessionDirName(oldPtyId))
    const newDaemonDir = join(getDaemonHistoryDir(), getHistorySessionDirName(newPtyId))
    await mkdir(oldDaemonDir, { recursive: true })
    await writeFile(join(oldDaemonDir, 'output.log'), 'hello')

    const oldShellDir = join(getHistoryRoot(), hashWorktreeId(oldWorktreeId))
    const newShellDir = join(getHistoryRoot(), hashWorktreeId(newWorktreeId))
    await mkdir(oldShellDir, { recursive: true })
    await writeFile(join(oldShellDir, 'meta.json'), JSON.stringify({ worktreeId: oldWorktreeId }))

    const admin = join(oldRepoPath, '.git', 'worktrees', 'linked-wt')
    await writeFile(join(admin, 'gitdir'), `${relative(admin, join(linkedWt, '.git'))}\n`)
    await mkdir(join(sandbox, 'new-parent', 'nested'), { recursive: true })
    await rename(oldRepoPath, newRepoPath)
    await mkdir(oldRepoPath)
    await rename(join(newRepoPath, 'linked-wt'), linkedWt)
    const backlink = join(linkedWt, '.git')
    const originalLink = readFileSync(backlink, 'utf8')
    await writeFile(backlink, `gitdir: ${join(sandbox, 'foreign')}\n`)
    const move = () => call('repo.relocate', { repo: `id:${repo.id}`, path: newRepoPath })
    const rejected = await move()
    expect(rejected).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('backlink') }
    })
    expect(store.getRepos()[0].path).toBe(oldRepoPath)
    expect(readFileSync(backlink, 'utf8')).toContain('foreign')
    await writeFile(backlink, originalLink)

    expect(await move()).toMatchObject({ ok: true })
    await store.flushOrThrow()
    const persisted = readPersistedState(dataFile)
    const persistedRepo = persisted.repos.find((entry) => entry.id === repo.id)
    expect(persistedRepo).toMatchObject({
      id: repo.id,
      path: newRepoPath,
      worktreeBasePath: join(newRepoPath, '.worktrees'),
      externalWorktreeInboxBaselinePaths: [join(oldRepoPath, 'ext-base')],
      importedExternalWorktreePaths: [linkedWt],
      customWorktreeVisibilitySources: [{ id: 'src-1', rootPath: join(newRepoPath, 'vis-src') }]
    })
    expect(persisted.worktreeMeta[stayed]?.displayName).toBe('Stayed')
    expect(persisted.worktreeMeta[oldWorktreeId]).toBeUndefined()
    expect(persisted.worktreeMeta[newWorktreeId]).toMatchObject({
      displayName: 'Main Workspace',
      priorWorktreeIds: [oldWorktreeId],
      diffComments: [{ id: 'dc-1', worktreeId: newWorktreeId }]
    })
    expect(persisted.workspaceSession.activeWorktreeId).toBe(newWorktreeId)
    expect(persisted.workspaceSession.tabsByWorktree[newWorktreeId]?.[0]).toMatchObject({
      worktreeId: newWorktreeId,
      ptyId: newPtyId,
      startupCwd: join(newRepoPath, 'packages')
    })
    expect(persisted.workspaceSession.openFilesByWorktree?.[newWorktreeId]?.[0]).toMatchObject({
      worktreeId: newWorktreeId,
      filePath: newReadme
    })
    expect(persisted.workspaceSession.activeFileIdByWorktree?.[newWorktreeId]).toBe(newReadme)
    expect(persisted.workspaceSession.unifiedTabs?.[newWorktreeId]).toMatchObject([
      { id: newReadme, entityId: newReadme, worktreeId: newWorktreeId },
      { id: 'tab-chat-1', entityId: 'session-chat-1', worktreeId: newWorktreeId }
    ])
    expect(persisted.workspaceSession.tabGroups?.[newWorktreeId]?.[0]).toMatchObject({
      worktreeId: newWorktreeId,
      activeTabId: newReadme,
      tabOrder: [newReadme, 'tab-chat-1'],
      recentTabIds: ['tab-chat-1', newReadme]
    })
    expect(persisted.workspaceSession.markdownFrontmatterVisible?.[oldReadme]).toBeUndefined()
    expect(persisted.workspaceSession.markdownFrontmatterVisible?.[newReadme]).toBe(true)
    expect(persisted.workspaceSession.browserTabsByWorktree?.[newWorktreeId]?.[0]).toMatchObject({
      worktreeId: newWorktreeId,
      docLocation: { kind: 'workspace-doc', worktreeId: newWorktreeId, filePath: newGuide }
    })
    expect(persisted.workspaceSession.browserPagesByWorkspace?.['bw-1']?.[0]).toMatchObject({
      workspaceId: 'bw-1',
      worktreeId: newWorktreeId,
      docLocation: { kind: 'workspace-doc', worktreeId: newWorktreeId, filePath: newGuide },
      convertedFrom: {
        kind: 'workspace-doc',
        docLocation: { kind: 'workspace-doc', worktreeId: newWorktreeId, filePath: newReadme }
      }
    })
    expect(persisted.automations?.[0]?.workspaceId).toBe(newWorktreeId)
    expect(existsSync(join(newDaemonDir, 'output.log'))).toBe(true)
    expect(JSON.parse(readFileSync(join(newShellDir, 'meta.json'), 'utf8'))).toMatchObject({
      worktreeId: newWorktreeId
    })
    expect(recordStore.getRecord('session-chat-1')).toMatchObject({
      location: { workspaceId: newWorktreeId },
      launchDirectory: join(newRepoPath, 'packages')
    })
    const inspectDb = new Database(journalDomainDatabasePath(journalDir), { readonly: true })
    try {
      const row = inspectDb
        .prepare('SELECT workspace_id FROM journal_chat_state WHERE session_id = ?')
        .get('session-chat-1')
      const workspaceId =
        row && typeof row === 'object' && 'workspace_id' in row ? row.workspace_id : undefined
      expect(workspaceId).toBe(newWorktreeId)
    } finally {
      inspectDb.close()
    }
    const { stdout: repairedCommonDir } = await gitExecFileAsync(
      ['rev-parse', '--git-common-dir'],
      { cwd: linkedWt }
    )
    expect(await realpath(resolve(linkedWt, repairedCommonDir.trim()))).toBe(
      join(newRepoPath, '.git')
    )
  })

  it('keeps parent and nested chats separate after interruption following the journal write', async () => {
    const source = join(sandbox, 'repo')
    const destination = join(source, 'moved')
    const nested = join(destination, 'moved')
    await initGitRepo(source, 'init', 'https://github.com/acme/demo.git')
    await gitExecFileAsync(['worktree', 'add', '-b', 'nested', destination], { cwd: source })
    const { store, recordStore, dataFile, journalDir, seedChat, call } = await setupRuntime(sandbox)
    await call('repo.add', { path: source, kind: 'git' })
    const [repo] = store.getRepos()
    const id = (path: string) => composeWorktreeId(repo.id, path)
    store.setWorktreeMeta(hostWorktreeTarget({ id: id(destination), hostId: 'local' }), {
      displayName: 'Nested',
      instanceId: 'nested'
    })
    await seedChat(1, id(source), join(source, 'src'))
    await seedChat(2, id(destination), join(destination, 'docs'))
    const temp = join(sandbox, 'temp')
    await rename(source, temp)
    await mkdir(source)
    await rename(temp, destination)
    const move = () => call('repo.relocate', { repo: `id:${repo.id}`, path: destination })
    let persistedAtInterruption: unknown
    const rekey = recordStore.rekeyWorkspaceLocations.bind(recordStore)
    const interrupted = vi
      .spyOn(recordStore, 'rekeyWorkspaceLocations')
      .mockImplementation(async (entries) => {
        const updated = await rekey(entries)
        if (updated.includes('session-chat-1')) {
          persistedAtInterruption = readPersistedState(dataFile).repos[0]
          throw new Error('Interrupted after the journal commit')
        }
        return updated
      })
    try {
      expect(await move()).toMatchObject({
        ok: false,
        error: { code: 'repo_relocation_incomplete', data: { pending: ['chats'] } }
      })
    } finally {
      interrupted.mockRestore()
    }
    expect(persistedAtInterruption).toMatchObject({
      pendingRelocation: { chats: true, remainingChatPairs: [[id(source), id(destination)]] }
    })
    expect(await move()).toMatchObject({ ok: true })
    const db = new Database(journalDomainDatabasePath(journalDir), { readonly: true })
    try {
      for (const [session, path, subdir] of [
        ['session-chat-1', destination, 'src'],
        ['session-chat-2', nested, 'docs']
      ]) {
        expect(recordStore.getRecord(session)).toMatchObject({
          location: { workspaceId: id(path) },
          launchDirectory: join(path, subdir)
        })
        expect(
          db
            .prepare('SELECT workspace_id FROM journal_chat_state WHERE session_id = ?')
            .get(session)
        ).toMatchObject({ workspace_id: id(path) })
      }
    } finally {
      db.close()
    }
  })

  it('moves nested shell histories once and keeps unrelated collisions retryable', async () => {
    const source = join(sandbox, 'repo')
    const destination = join(source, 'moved')
    const nested = join(destination, 'moved')
    await initGitRepo(source, 'init', 'https://github.com/acme/demo.git')
    await gitExecFileAsync(['worktree', 'add', '-b', 'nested', destination], { cwd: source })
    const extra = join(source, 'extra')
    const movedExtra = join(destination, 'extra')
    await gitExecFileAsync(['worktree', 'add', '-b', 'extra', extra], { cwd: source })
    const { store, call, dataFile } = await setupRuntime(sandbox)
    await call('repo.add', { path: source, kind: 'git' })
    const [repo] = store.getRepos()
    const id = (path: string) => composeWorktreeId(repo.id, path)
    store.setWorktreeMeta(hostWorktreeTarget({ id: id(destination), hostId: 'local' }), {
      displayName: 'Nested',
      instanceId: 'nested'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: id(extra), hostId: 'local' }), {
      displayName: 'Extra',
      instanceId: 'extra'
    })
    const root = getHistoryRoot()
    const other = getHistoryRootWsl('test')
    const dir = (base: string, path: string) => join(base, hashWorktreeId(id(path)))
    const seed = async (base: string, path: string, contents: string) => {
      await mkdir(dir(base, path), { recursive: true })
      await writeFile(join(dir(base, path), 'history'), contents)
      await writeFile(join(dir(base, path), 'meta.json'), JSON.stringify({ worktreeId: id(path) }))
    }
    await seed(root, source, 'main')
    await seed(root, destination, 'linked')
    await seed(other, extra, 'other linked')
    await seed(other, movedExtra, 'unrelated')
    const temp = join(sandbox, 'temp')
    await rename(source, temp)
    await mkdir(source)
    await rename(temp, destination)
    const move = () => call('repo.relocate', { repo: `id:${repo.id}`, path: destination })
    expect(await move()).toMatchObject({
      ok: false,
      error: {
        code: 'repo_relocation_incomplete',
        message: expect.stringContaining(dir(other, movedExtra)),
        data: { pending: ['histories'] }
      }
    })
    const read = (base: string, path: string) =>
      readFileSync(join(dir(base, path), 'history'), 'utf8')
    expect(read(root, destination)).toBe('main')
    expect(read(root, nested)).toBe('linked')
    expect(read(other, movedExtra)).toBe('unrelated')
    expect(readPersistedState(dataFile).repos[0]).toMatchObject({
      pendingRelocation: { histories: true }
    })
    await rename(dir(other, movedExtra), join(sandbox, 'saved'))
    expect(await move()).toMatchObject({ ok: true })
    expect(read(root, destination)).toBe('main')
    expect(read(root, nested)).toBe('linked')
    expect(read(other, movedExtra)).toBe('other linked')
    for (const path of [destination, nested]) {
      expect(JSON.parse(readFileSync(join(dir(root, path), 'meta.json'), 'utf8'))).toMatchObject({
        worktreeId: id(path)
      })
    }
  })

  it('persists partial progress and resumes only unfinished steps at the same path', async () => {
    const source = join(sandbox, 'source')
    const destination = join(sandbox, 'destination')
    await initGitRepo(source, 'init', 'https://github.com/acme/demo.git')
    const { store, call, recordStore, dataFile } = await setupRuntime(sandbox)
    await call('repo.add', { path: source, kind: 'git' })
    const [repo] = store.getRepos()
    await rename(source, destination)
    const oldId = composeWorktreeId(repo.id, source)
    const newId = composeWorktreeId(repo.id, destination)
    const move = () => call('repo.relocate', { repo: `id:${repo.id}`, path: destination })
    await mkdir(join(sandbox, 'user-data'), { recursive: true })
    await writeFile(getHistoryRoot(), 'blocked')
    const journal = vi
      .spyOn(recordStore, 'rekeyWorkspaceLocations')
      .mockRejectedValueOnce(new Error('journal locked'))
    try {
      expect(await move()).toMatchObject({
        ok: false,
        error: { code: 'repo_relocation_incomplete', data: { pending: ['chats', 'histories'] } }
      })
      expect(readPersistedState(dataFile).repos[0]).toMatchObject({
        path: destination,
        pendingRelocation: { pairs: [[oldId, newId]], chats: true, histories: true }
      })
      expect(await move()).toMatchObject({
        ok: false,
        error: { code: 'repo_relocation_incomplete', data: { pending: ['histories'] } }
      })
      expect(readPersistedState(dataFile).repos[0]).toMatchObject({
        pendingRelocation: { chats: false, histories: true }
      })
      await rm(getHistoryRoot())
      const oldDir = join(getHistoryRoot(), hashWorktreeId(oldId))
      await mkdir(oldDir, { recursive: true })
      await writeFile(join(oldDir, 'history'), 'echo first')
      const newDir = join(getHistoryRoot(), hashWorktreeId(newId))
      await mkdir(newDir)
      await writeFile(join(newDir, 'history'), 'echo second')
      expect(await move()).toMatchObject({
        ok: false,
        error: { code: 'repo_relocation_incomplete', data: { pending: ['histories'] } }
      })
      expect(readPersistedState(dataFile).repos[0]).toMatchObject({
        pendingRelocation: { chats: false, histories: true }
      })
      expect(readFileSync(join(newDir, 'history'), 'utf8')).toBe('echo second')
      await rename(newDir, join(sandbox, 'saved-history'))
      expect(await move()).toMatchObject({ ok: true })
      expect(readFileSync(join(getHistoryRoot(), hashWorktreeId(newId), 'history'), 'utf8')).toBe(
        'echo first'
      )
      expect(readPersistedState(dataFile).repos[0]).not.toHaveProperty('pendingRelocation')
      expect(await move()).toMatchObject({ ok: true })
    } finally {
      journal.mockRestore()
    }
  })

  it('stops the physical pane and excludes spawns when a saved alias is dangling', async () => {
    const source = join(sandbox, 'source')
    const destination = join(sandbox, 'destination')
    await initGitRepo(source, 'init', 'https://github.com/acme/demo.git')
    const { runtime, store, call } = await setupRuntime(sandbox)
    const alias = join(sandbox, 'alias')
    await symlink(source, alias, 'junction')
    registerAlias(store, alias)
    const [repo] = store.getRepos()
    const id = composeWorktreeId(repo.id, source)
    const target = hostWorktreeTarget({ id, hostId: 'local' })
    runtime.registerPty('active', id)
    let spawnPath: Promise<string> | undefined
    let reversible = false
    runtime.setPtyController({
      write: () => true,
      kill: () => false,
      getForegroundProcess: async () => null,
      stopAndWait: async (ptyId) => {
        reversible = runtime.intentionalPtyStops.isReversibleStopInFlight(ptyId)
        spawnPath = runtime.acquireWorktreeTerminalSpawn(target).then((release) => {
          release()
          return store.getRepos()[0].path
        })
        await runtime.onPtyExit(ptyId, 0, undefined, { hostExitConfirmed: true })
        return true
      }
    })
    await rename(source, destination)
    expect(
      await call('repo.relocate', { repo: `id:${repo.id}`, path: destination, force: true })
    ).toMatchObject({ ok: true })
    expect({ spawnPath: await spawnPath, reversible }).toEqual({
      spawnPath: destination,
      reversible: true
    })
  })

  it('allows only one project to claim a checkout during concurrent forced moves', async () => {
    const first = join(sandbox, 'first')
    const second = join(sandbox, 'second')
    const destination = join(sandbox, 'target')
    await Promise.all([first, second, destination].map((dir) => initGitRepo(dir)))
    const { store, call } = await setupRuntime(sandbox)
    await call('repo.add', { path: first, kind: 'git' })
    await call('repo.add', { path: second, kind: 'git' })
    const replies = await Promise.all(
      store
        .getRepos()
        .map((repo) =>
          call('repo.relocate', { repo: `id:${repo.id}`, path: destination, force: true })
        )
    )
    expect(replies.map((reply) => reply.ok).sort()).toEqual([false, true])
    expect(store.getRepos().filter((row) => row.path === destination)).toHaveLength(1)
  })

  it('accepts a shallow copy when its boundary differs from the original root', async () => {
    const source = join(sandbox, 'full')
    const target = join(sandbox, 'shallow')
    await initGitRepo(source)
    await gitExecFileAsync(['commit', '--allow-empty', '-m', 'second'], { cwd: source })
    await gitExecFileAsync(['clone', '--no-local', '--depth=1', source, target], { cwd: sandbox })
    const { store, call } = await setupRuntime(sandbox)
    await call('repo.add', { path: source, kind: 'git' })
    const [repo] = store.getRepos()
    expect(await call('repo.relocate', { repo: `id:${repo.id}`, path: target })).toMatchObject({
      ok: true,
      result: { repo: { path: target } }
    })
  })

  it.each([false, true])(
    'recovers the physical checkout and its alias after a journal failure (nested %s)',
    async (nested) => {
      const source = join(sandbox, 'source')
      const alias = join(sandbox, 'alias')
      const destination = join(sandbox, 'destination')
      await initGitRepo(source)
      if (nested) {
        await gitExecFileAsync(['worktree', 'add', '-b', 'nested', join(source, 'wt')], {
          cwd: source
        })
      }
      await symlink(source, alias, 'junction')
      const { store, call, recordStore, seedChat, dataFile } = await setupRuntime(sandbox)
      registerAlias(store, alias)
      const id = (path: string) => composeWorktreeId('app', path)
      const paths = [source, alias, ...(nested ? [join(source, 'wt'), join(alias, 'wt')] : [])]
      seedPhysicalWorkspace(store, source, id(source), id(nested ? alias : source))
      for (const [index, path] of paths.entries()) {
        await seedChat(index + 1, id(path), join(path === alias ? source : path, 'docs'))
      }
      await rename(source, destination)
      const move = () => call('repo.relocate', { repo: 'id:app', path: destination, force: true })
      const interrupted = vi
        .spyOn(recordStore, 'rekeyWorkspaceLocations')
        .mockRejectedValueOnce(new Error('journal locked'))
      try {
        expect(await move()).toMatchObject({ ok: false, error: { data: { pending: ['chats'] } } })
      } finally {
        interrupted.mockRestore()
      }
      const state = readPersistedState(dataFile)
      const target = (path: string) =>
        path === source || path === alias ? destination : join(destination, 'wt')
      expect(state.repos[0]).toMatchObject({
        pendingRelocation: {
          pairs: expect.arrayContaining(paths.map((path) => [id(path), id(target(path))]))
        }
      })
      expect(state.workspaceSession.tabsByWorktree[id(destination)]).toMatchObject([
        { id: 'main-tab', worktreeId: id(destination), startupCwd: join(destination, 'src') }
      ])
      expect(state.workspaceSession.activeWorktreeId).toBe(id(destination))
      expect(state.workspaceSession.openFilesByWorktree?.[id(destination)]?.[0]?.filePath).toBe(
        join(destination, 'README.md')
      )
      expect(state.worktreeMeta[id(destination)]).toMatchObject({
        displayName: 'Physical',
        priorWorktreeIds: expect.arrayContaining([id(source), id(alias)])
      })
      await rm(alias)
      expect(await move()).toMatchObject({ ok: true })
      for (const [index, path] of paths.entries()) {
        expect(recordStore.getRecord(`session-chat-${index + 1}`)).toMatchObject({
          location: { workspaceId: id(target(path)) },
          launchDirectory: join(target(path), 'docs')
        })
      }
    }
  )

  it('records priorWorktreeIds without prior worktreeMeta and validates root symlinks', async () => {
    const oldPath = join(sandbox, 'sym-old')
    const newPath = join(sandbox, 'sym-new')
    const repoLink = join(sandbox, 'repo-link')
    const subLink = join(sandbox, 'sub-link')
    await initGitRepo(oldPath, 'sym-init')
    await mkdir(join(oldPath, 'src'), { recursive: true })

    const { dataFile, store, call } = await setupRuntime(sandbox)
    store.addRepo({
      id: 'repo-symlink',
      path: oldPath,
      displayName: 'Symlink Repo',
      badgeColor: '#000000',
      addedAt: 1,
      kind: 'git',
      folderUpgradeGitRootPath: join(oldPath, 'nested')
    })

    await rename(oldPath, newPath)
    await symlink(newPath, oldPath, 'junction')
    await symlink(newPath, repoLink, 'junction')
    await symlink(join(newPath, 'src'), subLink, 'junction')

    expect(await call('repo.relocate', { repo: 'id:repo-symlink', path: subLink })).toMatchObject({
      ok: false
    })
    expect(await call('repo.relocate', { repo: 'id:repo-symlink', path: repoLink })).toMatchObject({
      ok: true,
      result: { repo: { id: 'repo-symlink', path: newPath } }
    })

    await store.flushOrThrow()
    const persisted = readPersistedState(dataFile)
    const oldWorktreeId = composeWorktreeId('repo-symlink', oldPath)
    const newWorktreeId = composeWorktreeId('repo-symlink', newPath)
    expect(persisted.worktreeMeta[newWorktreeId]?.priorWorktreeIds).toContain(oldWorktreeId)
    expect(
      persisted.repos.find((entry) => entry.id === 'repo-symlink')?.folderUpgradeGitRootPath
    ).toBe(join(newPath, 'nested'))
  })

  it('enforces guardrails, checks root commits without remotes, and refreshes remote on --force', async () => {
    const repoA = join(sandbox, 'repo-a')
    const subDir = join(repoA, 'src')
    const linkedWt = join(sandbox, 'repo-a-wt')
    const nonRepo = join(sandbox, 'not-a-repo')
    const repoB = join(sandbox, 'repo-b')
    const localOnlyA = join(sandbox, 'local-only-a')
    const localOnlyB = join(sandbox, 'local-only-b')
    const otherRepoCopy = join(sandbox, 'other-repo')

    await initGitRepo(repoA, 'repo-a-init', 'https://github.com/acme/repo-a.git')
    await mkdir(subDir, { recursive: true })
    await gitExecFileAsync(['worktree', 'add', '-b', 'feat-wt', linkedWt], { cwd: repoA })
    await mkdir(nonRepo, { recursive: true })
    await initGitRepo(repoB, 'repo-b-init', 'https://github.com/acme/repo-b.git')
    await initGitRepo(localOnlyA, 'local-a-init')
    await initGitRepo(localOnlyB, 'local-b-init')
    await initGitRepo(otherRepoCopy, 'other-init', 'https://github.com/acme/other.git')

    const { store, call } = await setupRuntime(sandbox)
    await call('repo.add', { path: repoA, kind: 'git' })
    await call('repo.add', { path: repoB, kind: 'git' })
    await call('repo.add', { path: localOnlyA, kind: 'git' })
    await call('repo.add', { path: nonRepo, kind: 'folder' })

    const folderRepo = store.getRepos().find((r) => r.path === nonRepo)!
    const mainRepo = store.getRepos().find((r) => r.path === repoA)!
    const localRepo = store.getRepos().find((r) => r.path === localOnlyA)!

    expect(await call('repo.relocate', { repo: `id:${folderRepo.id}`, path: repoA })).toMatchObject(
      { ok: false }
    )
    for (const target of [subDir, linkedWt, repoB, join(sandbox, 'missing')]) {
      const path = `${target}-link`
      await symlink(target, path, 'junction')
      expect(
        await call('repo.relocate', { repo: `id:${mainRepo.id}`, path, force: true }),
        path
      ).toMatchObject({ ok: false })
    }
    for (const path of [nonRepo, subDir, linkedWt, repoB]) {
      expect(await call('repo.relocate', { repo: `id:${mainRepo.id}`, path }), path).toMatchObject({
        ok: false
      })
    }
    expect(
      await call('repo.relocate', { repo: `id:${mainRepo.id}`, path: otherRepoCopy })
    ).toMatchObject({ ok: false, error: { code: 'repo_identity_mismatch' } })
    expect(
      await call('repo.relocate', { repo: `id:${localRepo.id}`, path: localOnlyB })
    ).toMatchObject({ ok: false, error: { code: 'repo_identity_mismatch' } })

    await rename(localOnlyA, join(sandbox, 'gone'))
    const unverified = { repo: `id:${localRepo.id}`, path: localOnlyB }
    expect(await call('repo.relocate', unverified)).toMatchObject({
      ok: false,
      error: { code: 'repo_identity_mismatch', message: expect.stringContaining('--force') }
    })
    expect(await call('repo.relocate', { ...unverified, force: true })).toMatchObject({ ok: true })
    expect(
      await call('repo.relocate', {
        repo: `id:${mainRepo.id}`,
        path: otherRepoCopy,
        force: true
      })
    ).toMatchObject({
      ok: true,
      result: {
        repo: {
          id: mainRepo.id,
          path: otherRepoCopy,
          gitRemoteIdentity: { canonicalKey: 'github.com/acme/other' }
        }
      }
    })
  })
})
