import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { BotController } from './bot-controller'
import { localBotHomeFilesystem, type BotHomeFilesystem } from './bot-home'
import {
  readWorkspaceChatPlacements,
  writeWorkspaceChatPlacement
} from './bot-workspace-chat-placement-store'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function fixture(fields: Partial<Bot> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-bot-placement-'))
  tempDirs.push(root)
  const bot = makeTestBot(fields)
  await mkdir(join(root, bot.folder), { recursive: true })
  const deps = { filesystem: localBotHomeFilesystem, botsRoot: () => root }
  return { root, bot, deps }
}

function controller(bot: Bot, root: string, filesystem: BotHomeFilesystem, notify: () => void) {
  const store = {
    getBots: () => [bot],
    saveBot: () => {
      throw new Error('placement must not rewrite the Bot record')
    },
    removeBot: () => {},
    getProjectGroups: () => [],
    createProjectGroup: () => {
      throw new Error('unused')
    },
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => {}
  }
  return new BotController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: placement reads only this BotStore subset.
    getStore: () => store as never,
    notifyBotsWritten: notify,
    createFolderWorkspace: async () => {
      throw new Error('unused')
    },
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    botsRoot: () => root,
    slackIconsRoot: () => join(root, 'icons'),
    filesystem
  })
}

describe('workspace chat placement persistence', () => {
  it('survives a legacy Bot rewrite and a fresh read, and clears only the requested instance', async () => {
    const { bot, deps } = await fixture({
      workspaceChatPlacements: [{ instanceId: 'legacy', chatId: 'legacy-chat' }]
    })
    await writeWorkspaceChatPlacement(bot, deps, 'current', 'project')

    // An older host parses and rewrites bot.json without the field it does not know.
    const legacy = { ...bot }
    delete legacy.workspaceChatPlacements
    expect(await readWorkspaceChatPlacements(legacy, deps)).toEqual([
      { instanceId: 'legacy', chatId: 'legacy-chat' },
      { instanceId: 'current', chatId: 'project' }
    ])

    await writeWorkspaceChatPlacement(legacy, deps, 'current', null)
    expect(await readWorkspaceChatPlacements(legacy, deps)).toEqual([
      { instanceId: 'legacy', chatId: 'legacy-chat' }
    ])
  })

  it('migrates unchanged legacy choices and every legacy entry on a no-op reset', async () => {
    const unchanged = await fixture({
      workspaceChatPlacements: [{ instanceId: 'legacy', chatId: 'legacy-chat' }]
    })
    await expect(
      writeWorkspaceChatPlacement(unchanged.bot, unchanged.deps, 'legacy', 'legacy-chat')
    ).resolves.toMatchObject({ changed: true, previousChatId: 'legacy-chat' })
    const stripped = { ...unchanged.bot }
    delete stripped.workspaceChatPlacements
    expect(await readWorkspaceChatPlacements(stripped, unchanged.deps)).toEqual([
      { instanceId: 'legacy', chatId: 'legacy-chat' }
    ])

    const reset = await fixture({
      workspaceChatPlacements: [{ instanceId: 'other', chatId: 'other-chat' }]
    })
    await writeWorkspaceChatPlacement(reset.bot, reset.deps, 'unplaced', null)
    const afterReset = { ...reset.bot }
    delete afterReset.workspaceChatPlacements
    expect(await readWorkspaceChatPlacements(afterReset, reset.deps)).toEqual([
      { instanceId: 'other', chatId: 'other-chat' }
    ])
  })

  it('does not overwrite corrupt sidecar state or resurrect its legacy mirror', async () => {
    const { root, bot, deps } = await fixture({
      workspaceChatPlacements: [{ instanceId: 'legacy', chatId: 'legacy-chat' }]
    })
    const path = join(root, bot.folder, 'workspace-chat-placements.json')
    await writeFile(path, '{broken')
    await expect(writeWorkspaceChatPlacement(bot, deps, 'legacy', 'project')).rejects.toThrow(
      'workspace_chat_placements_invalid'
    )
    expect(await readFile(path, 'utf8')).toBe('{broken')
  })

  it('does not acknowledge or notify before the durable replace completes', async () => {
    const { root, bot } = await fixture()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started!: () => void
    const replacing = new Promise<void>((resolve) => {
      started = resolve
    })
    const filesystem: BotHomeFilesystem = {
      ...localBotHomeFilesystem,
      replaceBytes: async (path, bytes) => {
        started()
        await gate
        await localBotHomeFilesystem.replaceBytes(path, bytes)
      }
    }
    let notices = 0
    const bots = controller(bot, root, filesystem, () => notices++)

    const pending = bots.chatPlacements.place(bot.id, 'instance', 'project')
    await replacing
    expect(notices).toBe(0)
    release()
    await expect(pending).resolves.toMatchObject({ changed: true, previousChatId: null })
    expect(notices).toBe(1)
    expect(await bots.chatPlacements.read(bot.id)).toEqual([
      { instanceId: 'instance', chatId: 'project' }
    ])
  })

  it('keeps the previous durable placement and sends no notice when a replace fails', async () => {
    const { root, bot, deps } = await fixture()
    await writeWorkspaceChatPlacement(bot, deps, 'instance', 'before')
    let fail = true
    const filesystem: BotHomeFilesystem = {
      ...localBotHomeFilesystem,
      replaceBytes: async (path, bytes) => {
        if (fail) {
          throw new Error('disk_full')
        }
        await localBotHomeFilesystem.replaceBytes(path, bytes)
      }
    }
    let notices = 0
    const bots = controller(bot, root, filesystem, () => notices++)

    await expect(bots.chatPlacements.place(bot.id, 'instance', 'after')).rejects.toThrow(
      'disk_full'
    )
    expect(notices).toBe(0)
    expect(await bots.chatPlacements.read(bot.id)).toEqual([
      { instanceId: 'instance', chatId: 'before' }
    ])

    fail = false
    await bots.chatPlacements.place(bot.id, 'instance', 'after')
    expect(notices).toBe(1)
    expect(await bots.chatPlacements.read(bot.id)).toEqual([
      { instanceId: 'instance', chatId: 'after' }
    ])
  })
})
