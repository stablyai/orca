import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { BotUpdate } from '#shared/rpc-contract/bots-lifecycle-params'
import { ProfileStateWriterError } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcContext } from '../../runtime/rpc/core'
import { deleteBotHandler } from '../../runtime/rpc/methods/bots/roster/delete-cleanup'
import { updateBot } from '../../runtime/rpc/methods/bots-update'
import { BotController } from './bot-controller'
import { applyBotPackage } from '../sharing/bot-package-apply'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import { makeTestBot } from './bot.test-fixture'

function controllerWith(initial: Bot) {
  const records = [initial]
  const removeBot = vi.fn((target: Bot) => {
    const index = records.findIndex((entry) => entry.id === target.id)
    if (index !== -1) {
      records.splice(index, 1)
    }
  })
  const flushToDisk = vi.fn(async () => undefined)
  const store = {
    flushPendingOrThrowAsync: flushToDisk,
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
    updateFolderWorkspace: vi.fn(),
    parts: {
      bots: { getBotOfferRow: () => undefined, saveBotOfferRow: vi.fn() }
    }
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
    shareRolesFile: () => 'bot-share-roles.json',
    notifyBotsWritten: vi.fn(),
    createFolderWorkspace: vi.fn(),
    deleteFolderWorkspace: vi.fn(async () => undefined),
    deleteBotAutomations: vi.fn(async () => undefined)
  })
  return { bots, records, removeBot, filesystem, flushToDisk }
}

describe('protected bots', () => {
  it('accepts protected in bots.update and saves it', async () => {
    const { bots, records } = controllerWith(makeTestBot({ id: 'bot-1', name: 'Reviewer' }))
    const params = BotUpdate.parse({ botId: 'bot-1', updates: { protected: true } })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only the bot records for this update.
    const context = { runtime: { parts: { bots: { records: bots } } } } as unknown as RpcContext

    const { bot } = await updateBot(params, context)

    expect(bot.protected).toBe(true)
    expect(records[0]?.protected).toBe(true)
  })

  it('refuses bots.delete while protected, then deletes once cleared', async () => {
    const { bots, records, removeBot } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer' })
    )
    await bots.setProtected('bot-1', true)
    const refusal =
      'Bot "Reviewer" is protected from deletion. Clear it with bots.update ({ protected: false }) before deleting the bot.'

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler refuses before touching any other runtime member.
    const runtime = {
      parts: { bots: { records: { list: () => records } } }
    } as unknown as OrcaRuntimeService
    await expect(deleteBotHandler({ botId: 'bot-1' }, runtime)).rejects.toThrow(refusal)
    await expect(bots.delete({ botId: 'bot-1' })).rejects.toThrow(refusal)
    expect(removeBot).not.toHaveBeenCalled()

    await bots.setProtected('bot-1', false)
    await expect(bots.delete({ botId: 'bot-1' })).resolves.toEqual({ deleted: true })
    expect(removeBot).toHaveBeenCalledOnce()
  })

  it('unprotects and removes the record of a bot whose folder now holds another bot', async () => {
    const { bots, removeBot, filesystem } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer', protected: true })
    )
    vi.mocked(filesystem.readText).mockResolvedValue('{"id":"bot-2"}')

    await expect(bots.setProtected('bot-1', false)).resolves.toMatchObject({ protected: false })
    await expect(bots.delete({ botId: 'bot-1', deleteFolder: true })).rejects.toThrow(
      'bot_folder_not_owned'
    )
    expect(removeBot).not.toHaveBeenCalled()
    await expect(bots.delete({ botId: 'bot-1' })).resolves.toEqual({ deleted: true })
    expect(filesystem.writeText).not.toHaveBeenCalled()
  })

  it('a protection saved first stops the delete before its cleanup', async () => {
    const { bots, removeBot } = controllerWith(makeTestBot({ id: 'bot-1', name: 'Reviewer' }))
    const cleanup = vi.fn(async () => undefined)

    const protect = bots.setProtected('bot-1', true)
    const deletion = bots.delete({ botId: 'bot-1' }, false, cleanup)

    await expect(protect).resolves.toMatchObject({ protected: true })
    await expect(deletion).rejects.toThrow('is protected from deletion')
    expect(cleanup).not.toHaveBeenCalled()
    expect(removeBot).not.toHaveBeenCalled()
  })

  it('runs cleanup outside the queue and refuses protection until the delete ends', async () => {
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
    // The queue is free while cleanup waits: an ordinary edit goes through at once.
    await expect(bots.update('bot-1', { paused: true })).resolves.toMatchObject({ paused: true })
    await expect(bots.setProtected('bot-1', true)).rejects.toThrow('is being deleted')
    finishCleanup()

    await expect(deletion).resolves.toEqual({ deleted: true })
    expect(cleanup.mock.invocationCallOrder[0]).toBeLessThan(
      removeBot.mock.invocationCallOrder[0] ?? 0
    )
    expect(records).toHaveLength(0)
  })

  it('keeps the bot, and so its home folder, until a delete already cleaning up is done', async () => {
    const { bots, removeBot } = controllerWith(makeTestBot({ id: 'bot-1', name: 'Reviewer' }))
    let finishCleanup = () => {}
    const cleanup = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCleanup = resolve
        })
    )

    const deletion = bots.delete({ botId: 'bot-1' }, false, cleanup)
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce())
    const others = Promise.allSettled([
      bots.delete({ botId: 'bot-1' }),
      bots.discardUnfinished('bot-1')
    ])
    await new Promise((resolve) => setImmediate(resolve))
    expect(removeBot).not.toHaveBeenCalled()
    finishCleanup()

    await expect(deletion).resolves.toEqual({ deleted: true })
    await others
    expect(removeBot).toHaveBeenCalledOnce()
  })

  it('signs a bot out in its rollback, ahead of an owner delete that then finds no bot', async () => {
    const { bots, removeBot } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer', protected: true })
    )
    const signOut = vi.fn(async () => undefined)
    const ownerSignOut = vi.fn(async () => undefined)

    const rollback = bots.discardUnfinished('bot-1', false, signOut)
    const deletion = bots.delete({ botId: 'bot-1' }, false, ownerSignOut)

    await expect(rollback).resolves.toEqual({ deleted: true })
    await expect(deletion).rejects.toThrow('bot_not_found')
    expect(signOut).toHaveBeenCalledOnce()
    expect(signOut.mock.invocationCallOrder[0]).toBeLessThan(
      removeBot.mock.invocationCallOrder[0] ?? 0
    )
    expect(ownerSignOut).not.toHaveBeenCalled()
  })

  it('keeps protection as saved in a general update', async () => {
    const { bots, records } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer', protected: true })
    )

    await bots.update('bot-1', { protected: false, paused: true })

    expect(records[0]).toMatchObject({ protected: true, paused: true })
  })

  it('lets the bot be protected again after a delete fails in its cleanup', async () => {
    const { bots, removeBot } = controllerWith(makeTestBot({ id: 'bot-1', name: 'Reviewer' }))

    await expect(
      bots.delete({ botId: 'bot-1' }, false, async () => {
        throw new Error('unsaved drafts')
      })
    ).rejects.toThrow('unsaved drafts')

    await expect(bots.setProtected('bot-1', true)).resolves.toMatchObject({
      protected: true
    })
    expect(removeBot).not.toHaveBeenCalled()
  })

  it('refuses a protection change from a teammate or the bot itself', async () => {
    const { bots, records } = controllerWith(makeTestBot({ id: 'bot-1', name: 'Reviewer' }))
    const params = BotUpdate.parse({ botId: 'bot-1', updates: { protected: false } })
    const refusal = 'Only the owner can change deletion protection'
    const scope = { kind: 'bot-share' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only callerScope and caller before the bot records.
    const teammate = {
      runtime: { parts: { bots: { records: bots } } },
      callerScope: scope
    } as unknown as RpcContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only callerScope and caller before the bot records.
    const agent = {
      runtime: { parts: { bots: { records: bots } } },
      caller: { kind: 'local-cli' }
    } as unknown as RpcContext
    await bots.setProtected('bot-1', true)

    await expect(updateBot(params, teammate)).rejects.toThrow(refusal)
    await expect(updateBot(params, agent)).rejects.toThrow(refusal)
    expect(records[0]?.protected).toBe(true)
  })

  it('refuses a protection change sent with another field, saving neither', async () => {
    const { bots, records } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer', protected: true })
    )
    const params = BotUpdate.parse({
      botId: 'bot-1',
      updates: { protected: false, permissionMode: null, projectId: 'project-2' }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot refuses before reading more of the runtime.
    const context = { runtime: { parts: { bots: { records: bots } } } } as unknown as RpcContext
    const before = structuredClone(records[0])

    await expect(updateBot(params, context)).rejects.toThrow('on its own')
    expect(records[0]).toEqual(before)
  })

  it('commits a protection change to disk before confirming it', async () => {
    const { bots, records, flushToDisk } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer' })
    )
    const onDisk: (boolean | undefined)[] = []
    flushToDisk.mockImplementation(async () => {
      await new Promise((resolve) => setImmediate(resolve))
      onDisk.push(records[0]?.protected)
    })

    await bots.setProtected('bot-1', true)

    expect(onDisk).toEqual([true])
  })

  it('keeps the bot protected when clearing it cannot reach the disk', async () => {
    const { bots, records, removeBot, flushToDisk } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer', protected: true })
    )
    flushToDisk.mockRejectedValue(new Error('disk full'))

    // Unconfirmed even for a known failure: another save may have written the clear before the undo.
    await expect(bots.setProtected('bot-1', false)).rejects.toThrow(
      /\(disk full\).*check it again after Orca restarts/
    )

    expect(records[0]?.protected).toBe(true)
    await expect(bots.delete({ botId: 'bot-1' })).rejects.toThrow('is protected from deletion')
    expect(removeBot).not.toHaveBeenCalled()
  })

  it('says a clear is unconfirmed when it may be on disk and the undo is refused', async () => {
    const { bots, records, flushToDisk } = controllerWith(
      makeTestBot({ id: 'bot-1', name: 'Reviewer', protected: true })
    )
    const lost = new ProfileStateWriterError('writer-exit', 'writer exited', 'indeterminate')
    flushToDisk.mockRejectedValueOnce(lost).mockRejectedValueOnce(new Error('revision changed'))

    await expect(bots.setProtected('bot-1', false)).rejects.toMatchObject({
      message: expect.stringContaining('check it again after Orca restarts'),
      cause: lost
    })
    expect(records[0]?.protected).toBe(true)

    // An undo that reaches the disk settles it: the save simply failed.
    flushToDisk.mockRejectedValueOnce(lost)
    await expect(bots.setProtected('bot-1', false)).rejects.toBe(lost)
  })

  it('discards a bot whose making failed even if it was protected meanwhile', async () => {
    const made = makeTestBot({ id: 'bot-1', name: 'Reviewer' })
    const { bots, removeBot, filesystem } = controllerWith(made)
    const setup = { connectors: [], toolsToSignIn: [], schedulesOff: [], eventsSuggested: [] }
    const pkg = { files: [], tools: [], schedules: [], setup }

    const install = applyBotPackage(
      { bots, filesystem, botsRoot: () => 'bots', createPausedSchedule: vi.fn() },
      made,
      pkg,
      async (bot) => {
        await bots.setProtected(bot.id, true)
        throw new Error('install failed')
      }
    )

    await expect(install).rejects.toThrow('install failed')
    expect(removeBot).toHaveBeenCalledOnce()
    expect(bots.list()).toHaveLength(0)
  })
})
