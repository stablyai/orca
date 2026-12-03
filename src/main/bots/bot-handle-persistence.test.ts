import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import type { Store } from '../persistence/loading-store/store'
import { RuntimeProjectGroupController } from '../runtime/repositories/runtime-project-group-controller'
import { BotController } from './bot-controller'
import { localBotHomeFilesystem } from './bot-home'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: () => [],
  sshConfigHostsToTargets: () => []
}))
vi.mock('../telemetry/client', () => ({ track: () => {} }))

let store: Store
let bots: BotController
let homes: string

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-handle-profile-'))
  homes = join(testState.dir, 'bots')
  store = createStore()
  const groups = new RuntimeProjectGroupController({
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: () => {},
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: async () => {},
    acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
    cleanupRemovedFolderWorkspaceState: () => {},
    emitWorktreeLifecycle: () => {}
  })
  bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (input) =>
      (await groups.createFolderWorkspace(input)).folderWorkspace,
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    leaveBotGroups: async () => {},
    botsRoot: () => homes,
    slackIconsRoot: () => join(testState.dir, 'icons'),
    filesystem: localBotHomeFilesystem
  })
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('persists handles without moving homes and rejects conflicting writes before changing disk', async () => {
  const legacy = await bots.create({ name: 'Legacy', agent: 'codex' })
  const custom = await bots.update(legacy.id, { handle: 'reviewer' })
  expect(custom).toMatchObject({
    id: legacy.id,
    folder: 'legacy',
    folderWorkspaceId: legacy.folderWorkspaceId,
    handle: 'reviewer'
  })
  const created = await bots.create({ name: 'Writer', agent: 'codex' })
  expect(
    createStore()
      .getBots()
      .find((bot) => bot.id === legacy.id)?.handle
  ).toBe('reviewer')
  await bots.update(created.id, { handle: 'legacy' })
  const homeFile = join(homes, 'legacy', 'bot.json')
  const before = readFileSync(homeFile, 'utf8')
  await expect(bots.update(legacy.id, { handle: null, name: 'Changed' })).rejects.toThrow(
    'already uses'
  )
  expect(readFileSync(homeFile, 'utf8')).toBe(before)
  expect(store.getBots().find((bot) => bot.id === legacy.id)?.handle).toBe('reviewer')
  expect(() => store.saveBot({ ...custom, handle: 'INVALID' })).toThrow('lowercase')
  expect(() => store.saveBot({ ...custom, handle: 'legacy' })).toThrow('already uses')
  await bots.update(created.id, { handle: null })
  await expect(bots.update(legacy.id, { handle: 'writer' })).rejects.toThrow('already uses')
  const cleared = await bots.update(legacy.id, { handle: null })
  expect(cleared.handle).toBeUndefined()
  expect(cleared.folder).toBe('legacy')
  await store.flushAsync()
  const reloaded = createStore()
  expect(reloaded.getBots().find((bot) => bot.id === legacy.id)).toMatchObject({
    folder: 'legacy',
    name: 'Legacy'
  })
  expect(reloaded.getBots().find((bot) => bot.id === legacy.id)?.handle).toBeUndefined()
})

it('persists a free default handle for a new bot without changing its allocated directory', async () => {
  const owner = await bots.create({ name: 'Owner', agent: 'codex' })
  await bots.update(owner.id, { handle: 'reviewer' })
  const occupiedSuffix = await bots.create({ name: 'Reviewer-2', agent: 'codex' })
  const { bot: created } = await bots.createFromOffer({
    name: 'Reviewer',
    agent: 'codex',
    fromOffer: { botId: owner.id, offerId: 'reviewer-offer' }
  })
  if (!created) {
    throw new Error('The offer did not create a bot')
  }
  expect(created).toMatchObject({ folder: 'reviewer', handle: 'reviewer-3' })
  expect(JSON.parse(readFileSync(join(homes, 'reviewer', 'bot.json'), 'utf8')).id).toBe(created.id)
  const reloaded = createStore().getBots()
  expect(reloaded.find((bot) => bot.id === created.id)).toMatchObject({
    folder: 'reviewer',
    handle: 'reviewer-3'
  })
  expect(reloaded.find((bot) => bot.id === owner.id)).toMatchObject({
    folder: 'owner',
    handle: 'reviewer'
  })
  expect(reloaded.find((bot) => bot.id === occupiedSuffix.id)?.folder).toBe('reviewer-2')
  expect(reloaded.find((bot) => bot.id === occupiedSuffix.id)?.handle).toBeUndefined()
  await expect(bots.update(created.id, { handle: 'reviewer-2' })).rejects.toThrow('already uses')
  await expect(bots.update(created.id, { handle: null })).rejects.toThrow('already uses')
})
