import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { BotPortableDefinition } from '#shared/bots/projects/bot-portable-definition'
import {
  resolveBotLinkedProjects,
  resolveProjectFolders
} from '#shared/bots/projects/bot-linked-projects'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { RuntimeProjectGroupController } from '../../runtime/repositories/runtime-project-group-controller'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BotController } from '../core/bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../workspaces/bot-home'
import { linkBotFolderProject, unlinkBotFolderProject } from '../projects/bot-project-links'
import { exportBotDefinition, restoreBotDefinition } from './bot-definition-backup'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

let store: Store
let bots: BotController
const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  testState.dir = tempDir('orca-bots-definition-profile-')
  store = createStore()
  const projectGroups = new RuntimeProjectGroupController({
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    assertNoLiveChildWorker: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => undefined),
    acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn()
  })
  bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: vi.fn(),
    createFolderWorkspace: async (input) =>
      (await projectGroups.createFolderWorkspace(input)).folderWorkspace,
    deleteFolderWorkspace: vi.fn(async () => undefined),
    deleteBotAutomations: vi.fn(async () => undefined),
    leaveBotGroups: vi.fn(async () => {}),
    botsRoot: () => botsRootFolder(),
    slackIconsRoot: () => join(testState.dir, 'bot-slack-icons'),
    shareRolesFile: () => join(testState.dir, 'bot-share-roles.json'),
    filesystem: localBotHomeFilesystem,
    forgetBot: vi.fn()
  })
})

afterEach(async () => {
  await closeTestStores()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function linksRuntime(
  overrides: {
    listProjects?: () => readonly Project[]
    listRepos?: () => readonly Repo[]
    listSetups?: () => readonly ProjectHostSetup[]
  } = {}
) {
  const projects = overrides.listProjects ?? (() => store.getProjects())
  const repos = overrides.listRepos ?? (() => store.getRepos())
  const setups = overrides.listSetups ?? (() => store.getProjectHostSetups())
  return {
    parts: {
      bots: { records: bots },
      catalog: { listRepos: () => repos() }
    },
    listProjects: () => projects(),
    listVisibleProjectHostSetups: () => setups()
  }
}

it('backs up and restores Folder Project links, role, skills and selected memories without credentials or sessions', async () => {
  const projectA = tempDir('orca-bot-folder-a-')
  const projectB = tempDir('orca-bot-folder-b-')
  writeFileSync(join(projectA, 'INSTRUCTIONS.md'), 'A rules\n')
  writeFileSync(join(projectB, 'notes.txt'), 'B content\n')
  store.addRepo({
    id: 'folder-a',
    path: projectA,
    displayName: 'Client Docs',
    badgeColor: '#111111',
    addedAt: 1,
    kind: 'folder'
  })
  store.addRepo({
    id: 'folder-b',
    path: projectB,
    displayName: 'Delivery',
    badgeColor: '#222222',
    addedAt: 2,
    kind: 'folder'
  })
  const runtime = linksRuntime()

  const bot = await bots.create({ name: 'Ranger' })
  const home = join(botsRootFolder(), bot.folder)
  mkdirSync(join(home, 'skills', 'reports'), { recursive: true })
  writeFileSync(
    join(home, 'skills', 'reports', 'SKILL.md'),
    '---\nname: reports\ndescription: Writes reports\n---\nBody\n'
  )
  writeFileSync(join(home, 'skills', 'reports', 'make.sh'), '#!/bin/sh\necho hi\n')
  mkdirSync(join(home, 'skills', 'reports', 'child'), { recursive: true })
  writeFileSync(
    join(home, 'skills', 'reports', 'child', 'SKILL.md'),
    '---\nname: child\ndescription: Nested skill\n---\nNested body\n'
  )
  writeFileSync(join(home, 'skills', 'reports', 'child', 'notes.md'), 'Nested notes\n')
  writeFileSync(join(home, 'SOUL.md'), '# Ranger\n\nHandles client work.\n')
  writeFileSync(join(home, 'memory', 'clients.md'), 'Client A is important.\n')
  writeFileSync(join(home, 'memory', 'unselected.md'), 'Not selected.\n')
  mkdirSync(join(home, '.orca'), { recursive: true })
  writeFileSync(join(home, '.orca', 'bot-tools-credentials.json'), '{"key":"do-not-export"}')
  writeFileSync(join(home, 'sessions.db'), 'session-database-secret')

  const linked = await linkBotFolderProject(runtime, bot.id, 'Client Docs')
  expect(linked.projects).toMatchObject([
    {
      projectId: 'repo:folder-a',
      displayName: 'Client Docs',
      status: 'linked',
      folders: [{ path: projectA, workspaceSelector: `id:folder-a::${projectA}` }]
    }
  ])
  await linkBotFolderProject(runtime, bot.id, 'repo:folder-b')

  const backupDir = tempDir('orca-bot-backup-')
  const exported = await exportBotDefinition(runtime, {
    botId: bot.id,
    directory: backupDir,
    memory: ['clients']
  })
  expect(exported.skills).toEqual(['reports'])
  expect(exported.memory).toEqual(['clients'])
  expect(exported.projectCount).toBe(2)
  const backupText = readFileSync(exported.filePath, 'utf8')
  expect(backupText).toContain('Client Docs')
  expect(backupText).toContain('Delivery')
  expect(backupText).toContain('Client A is important.')
  expect(backupText).not.toContain('Not selected')
  expect(backupText).not.toContain('do-not-export')
  expect(backupText).not.toContain('session-database-secret')

  const restored = await restoreBotDefinition(runtime, { filePath: exported.filePath })
  expect(restored.bot.name).toBe('Ranger 2')
  expect(restored.restored).toEqual({ skills: ['reports'], memory: ['clients'] })
  expect(restored.projects.map((project) => project.status)).toEqual(['linked', 'linked'])
  const restoredHome = join(botsRootFolder(), restored.bot.folder)
  expect(readFileSync(join(restoredHome, 'SOUL.md'), 'utf8')).toContain('Handles client work.')
  expect(readFileSync(join(restoredHome, 'skills', 'reports', 'SKILL.md'), 'utf8')).toContain(
    'Writes reports'
  )
  expect(readFileSync(join(restoredHome, 'skills', 'reports', 'child', 'notes.md'), 'utf8')).toBe(
    'Nested notes\n'
  )
  expect(readFileSync(join(restoredHome, 'memory', 'clients.md'), 'utf8')).toContain(
    'Client A is important.'
  )
  expect(existsSync(join(restoredHome, 'memory', 'unselected.md'))).toBe(false)

  // A backup restored on a host without the registered projects keeps them as unresolved links.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test edits a backup file it just wrote.
  const definition = JSON.parse(backupText) as BotPortableDefinition
  definition.projects![0]!.projectId = 'repo:missing-here'
  definition.projects![0]!.displayName = 'Missing Folder'
  const missingFile = join(backupDir, 'missing.json')
  writeFileSync(missingFile, JSON.stringify(definition))
  const restoredMissing = await restoreBotDefinition(runtime, { filePath: missingFile })
  expect(restoredMissing.projects[0]).toMatchObject({
    projectId: 'repo:missing-here',
    displayName: 'Missing Folder',
    status: 'unresolved',
    savedFolders: [{ path: projectA }]
  })

  await unlinkBotFolderProject(runtime, bot.id, 'Client Docs')
  expect(readFileSync(join(projectA, 'INSTRUCTIONS.md'), 'utf8')).toBe('A rules\n')
  expect(readFileSync(join(projectB, 'notes.txt'), 'utf8')).toBe('B content\n')
  const remaining = bots.list().find((entry) => entry.id === bot.id)!
  expect(
    resolveBotLinkedProjects(remaining, {
      projects: store.getProjects(),
      repos: store.getRepos(),
      projectHostSetups: store.getProjectHostSetups()
    })
  ).toMatchObject([{ projectId: 'repo:folder-b', status: 'linked' }])

  const worktreeMeta: Record<string, WorktreeMeta> = {}
  const selectorRuntime = new OrcaRuntimeService(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => store.getProjects(),
      getRepos: () => store.getRepos(),
      getRepo: (id) => store.getRepos().find((repo) => repo.id === id),
      getProjectHostSetups: () => store.getProjectHostSetups(),
      getAllWorktreeMeta: () => worktreeMeta,
      getWorktreeMeta: (id) => worktreeMeta[id],
      setWorktreeMeta: (target, updates) =>
        (worktreeMeta[target.id] = { ...worktreeMeta[target.id], ...updates })
    })
  )
  const workspace =
    await selectorRuntime.parts.catalog.showManagedTerminalWorkspace('project:Delivery')
  expect(workspace.path).toBe(projectB)
  expect(existsSync(join(projectB, '.orca'))).toBe(false)
})

it('rejects credential-like skill files and definitions restore cannot accept without replacing a backup', async () => {
  const runtime = linksRuntime()
  const bot = await bots.create({ name: 'Keeper' })
  const home = join(botsRootFolder(), bot.folder)
  mkdirSync(join(home, 'skills', 'reports'), { recursive: true })
  writeFileSync(
    join(home, 'skills', 'reports', 'SKILL.md'),
    '---\nname: reports\ndescription: Writes reports\n---\n'
  )
  const backupDir = tempDir('orca-bot-backup-reject-')
  const exported = await exportBotDefinition(runtime, {
    botId: bot.id,
    directory: backupDir,
    memory: []
  })
  const original = readFileSync(exported.filePath, 'utf8')

  writeFileSync(join(home, 'skills', 'reports', '.env'), 'SECRET=do-not-export\n')
  await expect(
    exportBotDefinition(runtime, { botId: bot.id, directory: backupDir, memory: [] })
  ).rejects.toThrow(/credential-like file/)
  expect(readFileSync(exported.filePath, 'utf8')).toBe(original)
  rmSync(join(home, 'skills', 'reports', '.env'))

  writeFileSync(join(home, 'skills', 'reports', 'why?.md'), 'x')
  await expect(
    exportBotDefinition(runtime, { botId: bot.id, directory: backupDir, memory: [] })
  ).rejects.toThrow(/Skill reports contains a file path.*why\?\.md/)
  rmSync(join(home, 'skills', 'reports', 'why?.md'))

  writeFileSync(join(home, 'SOUL.md'), 'x'.repeat(512 * 1024 + 1))
  await expect(
    exportBotDefinition(runtime, { botId: bot.id, directory: backupDir, memory: [] })
  ).rejects.toThrow(/cannot be represented in a portable backup/)
  expect(readFileSync(exported.filePath, 'utf8')).toBe(original)
})

it('keeps host-qualified folder registrations apart and rejects remote-only links on this host', async () => {
  const localPath = tempDir('orca-bot-host-local-')
  const remoteProject: Project = {
    id: 'repo:shared',
    displayName: 'Shared',
    badgeColor: '#333333',
    kind: 'folder',
    sourceRepoIds: ['shared'],
    createdAt: 1,
    updatedAt: 1
  }
  const localRepo: Repo = {
    id: 'shared',
    path: localPath,
    displayName: 'Local Shared',
    badgeColor: '#333333',
    addedAt: 1,
    kind: 'folder'
  }
  const remoteRepo: Repo = {
    ...localRepo,
    path: '/srv/shared',
    displayName: 'Remote Shared',
    executionHostId: 'ssh:box'
  }
  const catalog = {
    projects: [remoteProject],
    repos: [localRepo, remoteRepo],
    projectHostSetups: []
  }
  expect(resolveProjectFolders(remoteProject, catalog, LOCAL_EXECUTION_HOST_ID)).toMatchObject([
    {
      path: localPath,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceSelector: `id:shared::${localPath}`
    }
  ])
  expect(resolveProjectFolders(remoteProject, catalog, 'ssh:box')).toMatchObject([
    { path: '/srv/shared', hostId: 'ssh:box' }
  ])

  const bot = await bots.create({ name: 'Scout' })
  const remoteOnlyProject: Project = {
    ...remoteProject,
    id: 'repo:remote-only',
    displayName: 'Remote Only',
    sourceRepoIds: ['remote-only']
  }
  const remoteOnlyRepo: Repo = { ...remoteRepo, id: 'remote-only', path: '/srv/remote-only' }
  await expect(
    linkBotFolderProject(
      linksRuntime({
        listProjects: () => [remoteOnlyProject],
        listRepos: () => [remoteOnlyRepo],
        listSetups: () => []
      }),
      bot.id,
      remoteOnlyProject.id
    )
  ).rejects.toThrow(/no registered folder to link on this computer/i)

  const longProject: Project = {
    ...remoteProject,
    id: 'repo:long',
    displayName: 'x'.repeat(201),
    sourceRepoIds: ['long']
  }
  const longRepo: Repo = { ...localRepo, id: 'long', path: localPath }
  await expect(
    linkBotFolderProject(
      linksRuntime({
        listProjects: () => [longProject],
        listRepos: () => [longRepo],
        listSetups: () => []
      }),
      bot.id,
      longProject.id
    )
  ).rejects.toThrow(/cannot be linked/)

  const docsA = tempDir('orca-bot-docs-a-')
  const docsB = tempDir('orca-bot-docs-b-')
  store.addRepo({
    id: 'docs-a',
    path: docsA,
    displayName: 'Docs A',
    badgeColor: '#444444',
    addedAt: 1,
    kind: 'folder'
  })
  store.addRepo({
    id: 'docs-b',
    path: docsB,
    displayName: 'Docs B',
    badgeColor: '#555555',
    addedAt: 2,
    kind: 'folder'
  })
  const storeRuntime = linksRuntime()
  await linkBotFolderProject(storeRuntime, bot.id, 'Docs A')
  await linkBotFolderProject(storeRuntime, bot.id, 'Docs B')
  store.updateProject('repo:docs-a', { displayName: 'Docs' })
  store.updateProject('repo:docs-b', { displayName: 'Docs' })
  await expect(unlinkBotFolderProject(storeRuntime, bot.id, 'Docs')).rejects.toThrow(
    /More than one linked Folder Project/
  )
  store.updateProject('repo:docs-b', { displayName: 'Delivery' })
  const unlinked = await unlinkBotFolderProject(storeRuntime, bot.id, 'Delivery')
  expect(unlinked.projects.map((project) => project.projectId)).toEqual(['repo:docs-a'])
})

it('refuses unsupported skill folder names by default but allows explicit selections', async () => {
  const runtime = linksRuntime()
  const bot = await bots.create({ name: 'Lister' })
  const home = join(botsRootFolder(), bot.folder)
  mkdirSync(join(home, 'skills', 'Reports'), { recursive: true })
  writeFileSync(
    join(home, 'skills', 'Reports', 'SKILL.md'),
    '---\nname: reports\ndescription: Reports\n---\n'
  )
  const backupDir = tempDir('orca-bot-backup-skill-name-')
  await expect(
    exportBotDefinition(runtime, { botId: bot.id, directory: backupDir, memory: [] })
  ).rejects.toThrow(/skills\/Reports/)
  const exported = await exportBotDefinition(runtime, {
    botId: bot.id,
    directory: backupDir,
    skills: [],
    memory: []
  })
  expect(exported.skills).toEqual([])
})

it.skipIf(process.platform === 'win32')(
  'aborts backup when the memory folder cannot be listed',
  async () => {
    const runtime = linksRuntime()
    const bot = await bots.create({ name: 'Note keeper' })
    const home = join(botsRootFolder(), bot.folder)
    const memoryDir = join(home, 'memory')
    mkdirSync(memoryDir, { recursive: true })
    writeFileSync(join(memoryDir, 'clients.md'), 'Client notes\n')
    const backupDir = tempDir('orca-bot-backup-memory-')
    chmodSync(memoryDir, 0o111)
    try {
      await expect(
        exportBotDefinition(runtime, { botId: bot.id, directory: backupDir })
      ).rejects.toThrow(/EACCES|permission/)
    } finally {
      chmodSync(memoryDir, 0o700)
    }
  }
)
