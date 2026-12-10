import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../persistence/persistence-test-harness'
import type { Store } from '../persistence/loading-store/store'
import {
  commitAgentSessionPublicationFence,
  holdAgentSessionPublicationFence
} from '../runtime/agent-session/agent-session-publication-fence'
import { RuntimeProjectGroupController } from '../runtime/repositories/runtime-project-group-controller'
import { BotController } from './bot-controller'
import { botHomeFolder, botsRootFolder, localBotHomeFilesystem } from './bot-home'

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../telemetry/client', () => ({ track: vi.fn() }))

let store: Store
let bots: BotController

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-profile-'))
  osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bots-home-'))
  store = createStore()
  const projectGroups = new RuntimeProjectGroupController({
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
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
    filesystem: localBotHomeFilesystem,
    forgetBot: vi.fn(),
    accountUserId: () => 'user-1'
  })
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(osHome.dir, { recursive: true, force: true })
})

/** Each bot's stored `reportsTo`, read from the profile on disk and not through the roster, which
 *  hides a dangling id. The id is shown as the saved bot it names; one that names none shows as itself. */
function savedReportingLines(): Record<string, string | null> {
  const saved = readPersistedState().bots ?? []
  const names = new Map(saved.map((bot) => [bot.id, bot.name]))
  return Object.fromEntries(
    saved.map((bot) => [
      bot.name,
      bot.reportsTo === undefined ? null : (names.get(bot.reportsTo) ?? bot.reportsTo)
    ])
  )
}

it('saves a move with its reports, and leaves no saved bot reporting to a deleted one', async () => {
  const chief = await bots.create({ name: 'Chief' })
  const lead = await bots.create({ name: 'Lead' })
  const reviewer = await bots.create({ name: 'Reviewer' })
  const tester = await bots.create({ name: 'Tester' })
  await bots.update(reviewer.id, { reportsTo: lead.id })
  await bots.update(tester.id, { reportsTo: lead.id })

  await bots.update(lead.id, { reportsTo: chief.id })
  await store.flushPendingOrThrowAsync()
  expect(savedReportingLines()).toEqual({
    Chief: null,
    Lead: 'Chief',
    Reviewer: 'Chief',
    Tester: 'Chief'
  })

  // A line two levels deep, as an older record could hold it. Deleting the bot in its middle saves
  // the report under the top of the line, which a delete that only ever cleared would not.
  store.saveBot({ ...reviewer, reportsTo: lead.id })
  await store.flushPendingOrThrowAsync()
  // No flush after either delete: its own write must carry its reports with it.
  await bots.delete({ botId: lead.id, deleteFolder: true })
  expect(savedReportingLines()).toEqual({ Chief: null, Reviewer: 'Chief', Tester: 'Chief' })

  await bots.delete({ botId: chief.id, deleteFolder: true })
  expect(savedReportingLines()).toEqual({ Reviewer: null, Tester: null })
})

it('keeps a pending open of a bot’s chat when its line moves or stays, and cancels one on any other change', async () => {
  const chief = await bots.create({ name: 'Chief' })
  const lead = await bots.create({ name: 'Lead' })
  const reviewer = await bots.create({ name: 'Reviewer' })
  await bots.update(reviewer.id, { reportsTo: lead.id })
  const key = JSON.stringify(['bot', reviewer.id])

  const throughMove = holdAgentSessionPublicationFence([key])
  const filedLead = await bots.update(lead.id, { reportsTo: chief.id })
  expect(bots.list().find((bot) => bot.id === reviewer.id)?.reportsTo).toBe(chief.id)
  expect(() => commitAgentSessionPublicationFence(throughMove.fence)).not.toThrow()

  // Asking again for the line a bot already has, a manager or the owner, saves nothing.
  const throughSameManager = holdAgentSessionPublicationFence([key])
  await bots.update(reviewer.id, { reportsTo: chief.id })
  expect(() => commitAgentSessionPublicationFence(throughSameManager.fence)).not.toThrow()
  const throughSameOwner = holdAgentSessionPublicationFence([JSON.stringify(['bot', chief.id])])
  await bots.update(chief.id, { reportsTo: null })
  expect(() => commitAgentSessionPublicationFence(throughSameOwner.fence)).not.toThrow()

  // A line two levels deep, as an older record could hold it: Chief, Lead, Reviewer. Setting Lead
  // under Chief again files Reviewer under Chief and saves nothing for Lead, whose record is the same.
  // Lead's record gets a fixed past updatedAt, so a second save of it would show.
  store.saveBot({ ...filedLead, updatedAt: 1_700_000_000_000 })
  store.saveBot({ ...reviewer, reportsTo: lead.id })
  await store.flushPendingOrThrowAsync()
  const savedLead = (): unknown => readPersistedState().bots?.find((bot) => bot.id === lead.id)
  const leadBefore = savedLead()
  const throughReportsOnly = holdAgentSessionPublicationFence([JSON.stringify(['bot', lead.id])])
  await bots.update(lead.id, { reportsTo: chief.id })
  await store.flushPendingOrThrowAsync()
  expect(savedReportingLines()).toEqual({ Chief: null, Lead: 'Chief', Reviewer: 'Chief' })
  expect(leadBefore).toMatchObject({
    name: 'Lead',
    reportsTo: chief.id,
    updatedAt: 1_700_000_000_000
  })
  expect(savedLead()).toEqual(leadBefore)
  expect(() => commitAgentSessionPublicationFence(throughReportsOnly.fence)).not.toThrow()

  const throughRename = holdAgentSessionPublicationFence([key])
  await bots.update(reviewer.id, { name: 'Reviewer 2', reportsTo: null })
  expect(() => commitAgentSessionPublicationFence(throughRename.fence)).toThrow(
    'bot_link_target_changed'
  )
})

it('saves nothing but the pointer when an update asks only for the line', async () => {
  const chief = await bots.create({ name: 'Chief' })
  const lead = await bots.create({ name: 'Lead' })
  // A GitHub link from before links recorded who made them, while an account is signed in.
  store.saveBot({ ...lead, github: {}, updatedAt: 1_700_000_000_000 })
  await store.flushPendingOrThrowAsync()
  const savedLead = () => readPersistedState().bots?.find((bot) => bot.id === lead.id)
  const before = savedLead()

  const held = holdAgentSessionPublicationFence([JSON.stringify(['bot', lead.id])])
  const answered = await bots.update(lead.id, { reportsTo: chief.id })
  await store.flushPendingOrThrowAsync()
  expect(before?.github).toEqual({})
  expect(savedLead()).toEqual({ ...before, reportsTo: chief.id, updatedAt: answered.updatedAt })
  expect(answered.github).toEqual({})
  expect(() => commitAgentSessionPublicationFence(held.fence)).not.toThrow()

  // The same line again with another field is a general update, which gives the link its owner.
  const general = await bots.update(lead.id, { reportsTo: chief.id, paused: true })
  expect(general.github).toEqual({ ownerUserId: 'user-1' })
})

it('answers a line-only update that saves nothing with the stored record, not the home’s picture', async () => {
  const chief = await bots.create({ name: 'Chief' })
  const lead = await bots.create({ name: 'Lead' })
  // Lead already reports to Chief. Its record gets a fixed past updatedAt, so a save of it would show.
  store.saveBot({ ...lead, reportsTo: chief.id, updatedAt: 1_700_000_000_000 })
  await store.flushPendingOrThrowAsync()
  const savedLead = () => readPersistedState().bots?.find((bot) => bot.id === lead.id)
  const before = savedLead()
  // Its home holds a newer picture than its record.
  const manifest = join(botHomeFolder(lead), 'bot.json')
  const newerRevision = (lead.avatarRevision ?? 0) + 1
  const newer = JSON.stringify({
    ...JSON.parse(readFileSync(manifest, 'utf8')),
    avatar: 'mascot:Z9',
    avatarRevision: newerRevision
  })
  writeFileSync(manifest, newer)
  const written = statSync(manifest).mtimeMs

  const held = holdAgentSessionPublicationFence([JSON.stringify(['bot', lead.id])])
  const answered = await bots.update(lead.id, { reportsTo: chief.id })
  await store.flushPendingOrThrowAsync()
  expect(before).toMatchObject({ reportsTo: chief.id, updatedAt: 1_700_000_000_000 })
  expect(answered).toEqual(before)
  expect(savedLead()).toEqual(before)
  expect(readFileSync(manifest, 'utf8')).toBe(newer)
  expect(statSync(manifest).mtimeMs).toBe(written)
  expect(() => commitAgentSessionPublicationFence(held.fence)).not.toThrow()

  // The same line with another field is a general update, which answers with the home's picture.
  const general = await bots.update(lead.id, { reportsTo: chief.id, paused: true })
  expect(general).toMatchObject({ avatar: 'mascot:Z9', avatarRevision: newerRevision })
})
