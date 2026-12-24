import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { BotController } from './bot-controller'
import { makeTestBot } from './bot.test-fixture'
import {
  localBotHomeFilesystem,
  readBotRoster,
  type BotHomeFilesystem,
  type BotSpecialty
} from './bot-home'

describe('unchanged bot edits', () => {
  it.each([100, 1000])(
    'does no home writes or catalog publication with %i saved bots',
    async (count) => {
      const records: Bot[] = Array.from({ length: count }, (_, index) => ({
        id: `bot-${index}`,
        name: `Bot ${index}`,
        hostId: 'local',
        folder: `bot-${index}`,
        folderWorkspaceId: `fw-${index}`,
        agent: 'codex',
        avatar: null,
        paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [],
        slack: null,
        slackApps: [],
        linear: null,
        github: null,
        chatSessionId: null,
        createdAt: 1,
        updatedAt: 1
      }))
      const saveBot = vi.fn()
      const notify = vi.fn()
      const store = {
        getBots: () => records,
        saveBot,
        removeBot: vi.fn(),
        getProjectGroups: () => [],
        createProjectGroup: vi.fn(),
        getFolderWorkspaces: () => [],
        updateFolderWorkspace: vi.fn()
      }
      const io = vi.fn()
      const filesystem: BotHomeFilesystem = {
        readText: vi.fn().mockResolvedValue(null),
        readBytes: io,
        listNames: io,
        statFile: vi.fn().mockResolvedValue(null),
        isDirectory: vi.fn().mockResolvedValue(false),
        fileMissing: io,
        writeBytes: io,
        replaceBytes: io,
        writeText: io,
        replaceText: io,
        reserveDirectory: io,
        makeDirectory: io,
        removeTree: io
      }
      const bots = new BotController({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: update reads only the bot-store methods above.
        getStore: () => store as unknown as RuntimeStore,
        filesystem,
        botsRoot: () => 'bots',
        slackIconsRoot: () => 'slack-icons',
        notifyBotsWritten: notify,
        createFolderWorkspace: vi.fn(),
        deleteFolderWorkspace: vi.fn(),
        deleteBotAutomations: vi.fn()
      })
      const saved = records[count - 1]
      expect(await bots.update(`bot-${count - 1}`, () => null)).toBe(saved)
      expect(io).not.toHaveBeenCalled()
      expect(saveBot).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
    }
  )
})

// #70483: unchanged and overlapping rosters must not reread every SOUL.md.
it.each([1, 100])('reads only changed descriptions among %i bots', async (count) => {
  const records = Array.from({ length: count }, (_, i) =>
    makeTestBot({ id: String(i), folder: String(i) })
  )
  let revision = 1
  const readText = vi.fn(async () => (revision === 1 ? '' : 'Edited purpose'))
  const controller = new BotController({
    getStore: () => null,
    filesystem: {
      ...localBotHomeFilesystem,
      statFile: async (path) => ({ size: 0, mtimeMs: path === firstPath ? revision : 1 }),
      readText
    },
    botsRoot: () => 'bots',
    slackIconsRoot: () => 'slack-icons',
    notifyBotsWritten: vi.fn(),
    createFolderWorkspace: vi.fn(),
    deleteFolderWorkspace: vi.fn(),
    deleteBotAutomations: vi.fn()
  })
  const firstPath = join('bots', '0', 'SOUL.md')
  vi.spyOn(controller, 'list').mockReturnValue(records)
  expect((await controller.roster())[0]?.specialty).toBeNull()
  expect(readText).toHaveBeenCalledTimes(count)
  readText.mockClear()
  records[0]!.paused = true
  expect((await controller.roster())[0]?.paused).toBe(true)
  expect(readText).not.toHaveBeenCalled()
  revision++
  expect((await controller.roster())[0]?.specialty).toBe('Edited purpose')
  expect(readText).toHaveBeenCalledTimes(1)
})

it('joins cold reads and never restores evicted or superseded descriptions', async () => {
  const bot = makeTestBot()
  const cache = new Map<string, BotSpecialty>()
  let ino = 1
  const removed = Promise.withResolvers<string>()
  const replaced = Promise.withResolvers<string>()
  const readText = vi
    .fn(async () => 'Current')
    .mockReturnValueOnce(removed.promise)
    .mockReturnValueOnce(replaced.promise)
  const filesystem = {
    ...localBotHomeFilesystem,
    statFile: async () => ({ size: 7, mtimeMs: 1, ino }),
    readText
  }
  const roster = (bots = [bot]) => readBotRoster(bots, filesystem, 'bots', cache)
  const joined = Promise.all([roster(), roster()])
  await roster([])
  expect(readText).toHaveBeenCalledTimes(1)
  removed.resolve('Removed')
  await joined
  expect(cache.size).toBe(0)

  const older = roster()
  ino++
  expect((await roster())[0]?.specialty).toBe('Current')
  replaced.resolve('Earlier')
  await older
  expect((await roster())[0]?.specialty).toBe('Current')
  expect(readText).toHaveBeenCalledTimes(3)
})
