import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { RuntimeProjectGroupController } from '../../runtime/repositories/runtime-project-group-controller'
import { BotController } from './bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../workspaces/bot-home'

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

describe('BotController tabColor persistence round-trip', () => {
  let store: Store
  let bots: BotController

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-tab-color-profile-'))
    osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bots-tab-color-home-'))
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
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(osHome.dir, { recursive: true, force: true })
  })

  it('defaults to unset, persists normalized hex to store and bot.json, preserves across partial updates, and clears cleanly', async () => {
    const created = await bots.create({ name: 'Scout' })
    const botJsonPath = join(botsRootFolder(), created.folder, 'bot.json')
    expect(created.tabColor).toBeUndefined()
    expect(JSON.parse(readFileSync(botJsonPath, 'utf8')).tabColor).toBeUndefined()

    const colored = await bots.update(created.id, { tabColor: '#ABC' })
    expect(colored.tabColor).toBe('#aabbcc')
    expect(store.getBots().find((entry) => entry.id === created.id)?.tabColor).toBe('#aabbcc')
    expect(JSON.parse(readFileSync(botJsonPath, 'utf8')).tabColor).toBe('#aabbcc')

    // Partial unrelated update keeps existing tabColor intact.
    const paused = await bots.update(created.id, { paused: true })
    expect(paused.tabColor).toBe('#aabbcc')
    expect(store.getBots().find((entry) => entry.id === created.id)?.tabColor).toBe('#aabbcc')
    expect(JSON.parse(readFileSync(botJsonPath, 'utf8')).tabColor).toBe('#aabbcc')

    // Explicit null clears tabColor from both store and bot.json.
    const cleared = await bots.update(created.id, { tabColor: null })
    expect(cleared.tabColor).toBeUndefined()
    expect(store.getBots().find((entry) => entry.id === created.id)?.tabColor).toBeUndefined()
    expect(JSON.parse(readFileSync(botJsonPath, 'utf8')).tabColor).toBeUndefined()
  })
})
