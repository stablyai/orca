import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BotUpdate } from '../../shared/rpc-contract/bots-lifecycle-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { deleteBotHandler } from '../runtime/rpc/methods/bots-delete-cleanup'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import { BotController } from './bot-controller'
import type { BotHomeFilesystem } from './bot-home'
import { makeTestBot } from './bot.test-fixture'

function controllerWith(initial: Bot) {
  const records = [initial]
  const removeBot = vi.fn((target: Bot) => {
    const index = records.findIndex((entry) => entry.id === target.id)
    if (index !== -1) {
      records.splice(index, 1)
    }
  })
  const store = {
    getBots: () => records,
    getBotsIncludingPending: () => records,
    saveBot: (record: Bot) => {
      const index = records.findIndex((entry) => entry.id === record.id)
      if (index !== -1) {
        records[index] = record
      }
    },
    removeBot,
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotController reads only the bot-store methods above.
    getStore: () => store as unknown as RuntimeStore,
    filesystem,
    botsRoot: () => 'bots',
    slackIconsRoot: () => 'slack-icons',
    notifyBotsWritten: vi.fn(),
    createFolderWorkspace: vi.fn(),
    deleteFolderWorkspace: vi.fn(async () => undefined),
    deleteBotAutomations: vi.fn(async () => undefined)
  })
  return { bots, records, removeBot }
}

describe('protected bots', () => {
  it('accepts protected in bots.update and saves it', async () => {
    const { bots, records } = controllerWith(makeTestBot({ id: 'bot-1', name: 'Reviewer' }))
    const params = BotUpdate.parse({ botId: 'bot-1', updates: { protected: true } })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only runtime.bots for this update.
    const context = { runtime: { bots } } as unknown as RpcContext

    const { bot } = await updateBot(params, context)

    expect(bot.protected).toBe(true)
    expect(records[0]?.protected).toBe(true)
  })

  it('refuses bots.delete while protected, then deletes once cleared', async () => {
    const { bots, records, removeBot } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer' })
    )
    await bots.update('bot-1', { protected: true })
    const refusal =
      'Bot "Reviewer" is protected from deletion. Clear it with bots.update ({ protected: false }) before deleting the bot.'

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler refuses before touching any other runtime member.
    const runtime = { bots: { list: () => records } } as unknown as OrcaRuntimeService
    await expect(deleteBotHandler({ botId: 'bot-1' }, runtime)).rejects.toThrow(refusal)
    await expect(bots.delete({ botId: 'bot-1' })).rejects.toThrow(refusal)
    expect(removeBot).not.toHaveBeenCalled()

    await bots.update('bot-1', { protected: false })
    await expect(bots.delete({ botId: 'bot-1' })).resolves.toEqual({ deleted: true })
    expect(removeBot).toHaveBeenCalledOnce()
  })

  it('runs pre-delete cleanup in the queue, so a protection saved first stops it', async () => {
    const { bots, removeBot } = controllerWith(makeTestBot({ id: 'bot-1', name: 'Reviewer' }))
    const cleanup = vi.fn(async () => undefined)

    const protect = bots.update('bot-1', { protected: true })
    const deletion = bots.delete({ botId: 'bot-1' }, false, cleanup)

    await expect(protect).resolves.toMatchObject({ protected: true })
    await expect(deletion).rejects.toThrow('is protected from deletion')
    expect(cleanup).not.toHaveBeenCalled()
    expect(removeBot).not.toHaveBeenCalled()
  })

  it('holds a protecting update until a started delete has finished', async () => {
    const { bots, records, removeBot } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer' })
    )
    let finishCleanup = () => {}
    const cleanup = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCleanup = resolve
        })
    )

    const deletion = bots.delete({ botId: 'bot-1' }, false, cleanup)
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce())
    const protect = bots.update('bot-1', { protected: true })
    finishCleanup()

    await expect(deletion).resolves.toEqual({ deleted: true })
    await expect(protect).rejects.toThrow()
    expect(cleanup.mock.invocationCallOrder[0]).toBeLessThan(
      removeBot.mock.invocationCallOrder[0] ?? 0
    )
    expect(records).toHaveLength(0)
  })
})
