import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { BotController } from '../../../bots/core/bot-controller'
import { localBotHomeFilesystem } from '../../../bots/workspaces/bot-home'
import { createAdversarialHarness } from '../../../persistence/loading-store/profile-writing/durable-mutation-group-commit-adversarial.test-fixture'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

const RANGER: Bot = {
  id: 'bot-1',
  name: 'ranger',
  folder: 'bot-1',
  folderWorkspaceId: 'fw-1',
  hostId: 'local',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  github: null,
  linear: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const WORK = { id: 'work', email: 'work@example.com', managedAuthRuntime: 'host' }

function contextFor(extra: Partial<RpcContext>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only id and name for a claudeAccountId-only update.
  const bot = { id: 'bot-1', name: 'ranger' } as Bot
  const update = vi.fn(async (_id: string, edit: (current: Bot) => Partial<Bot>) => {
    return { ...bot, ...edit(bot) }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a claudeAccountId-only update reaches only requireStore, bots.update and the caller fields.
  const context = {
    runtime: {
      requireStore: () => ({ getSettings: () => ({ claudeManagedAccounts: [WORK] }) }),
      bots: { update }
    },
    ...extra
  } as unknown as RpcContext
  return { context, update }
}

describe('bots.update claudeAccountId', () => {
  it('is on disk once the update returns, so a crash cannot put the bot back on its old account', async () => {
    const { store, readDiskState } = await createAdversarialHarness()
    store.updateSettings({
      claudeManagedAccounts: [
        {
          id: 'work',
          email: 'work@example.com',
          authMethod: 'subscription-oauth',
          managedAuthPath: '',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    })
    const botsRoot = await mkdtemp(join(tmpdir(), 'orca-bot-pin-'))
    roots.push(botsRoot)
    const group = store.createProjectGroup({
      name: 'Bots',
      parentPath: botsRoot,
      createdFrom: 'manual'
    })
    // Renamed apart from its bot, as a workspace can be.
    const home = store.createFolderWorkspace({ projectGroupId: group.id, name: 'Review queue' })
    const ranger = { ...RANGER, folderWorkspaceId: home.id }
    store.saveBot(ranger)
    await store.flushPendingOrThrowAsync()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an update reads only these controller dependencies.
    const bots = new BotController({
      filesystem: localBotHomeFilesystem,
      botsRoot: () => botsRoot,
      getStore: () => store,
      notifyBotsWritten: () => {}
    } as unknown as ConstructorParameters<typeof BotController>[0])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a claudeAccountId-only update reaches only these runtime members.
    const context = {
      runtime: { requireStore: () => store, bots },
      caller: LOCAL_CLI_RPC_CALLER
    } as unknown as RpcContext
    const pinOnDisk = () => readDiskState().bots?.find((bot) => bot.id === 'bot-1')?.claudeAccountId

    vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValueOnce(new Error('disk is full'))
    const launch = { model: 'claude-opus-5-6' }
    await expect(bots.update('bot-1', { claudeAccountId: 'work', launch })).rejects.toThrow(
      'disk is full'
    )
    // Nothing starts on an account whose save failed, and a retry still counts the launch change.
    expect(store.getBots().find((bot) => bot.id === 'bot-1')).toEqual(ranger)
    expect(pinOnDisk()).toBeUndefined()

    const homeName = () => store.getFolderWorkspaces().find((entry) => entry.id === home.id)?.name
    const renamed = { name: 'scout', claudeAccountId: 'work' }
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValueOnce(new Error('disk is full'))
    await expect(bots.update('bot-1', renamed)).rejects.toThrow('disk is full')
    expect(homeName()).toBe('Review queue')
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementationOnce(async () => {
      store.updateFolderWorkspace(home.id, { name: 'Renamed meanwhile' })
      throw new Error('disk is full')
    })
    await expect(bots.update('bot-1', renamed)).rejects.toThrow('disk is full')
    expect(homeName()).toBe('Renamed meanwhile')

    const pin = () => updateBot({ botId: 'bot-1', updates: { claudeAccountId: 'work' } }, context)
    await pin()
    expect(pinOnDisk()).toBe('work')
    await updateBot({ botId: 'bot-1', updates: { claudeAccountId: null } }, context)
    expect(pinOnDisk()).toBeUndefined()
  })

  it('refuses a teammate the bot is shared with, before saving, even to clear it', async () => {
    const { context, update } = contextFor({
      callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'teammate' }
    })
    for (const claudeAccountId of ['work', null]) {
      await expect(
        updateBot({ botId: 'bot-1', updates: { claudeAccountId } }, context)
      ).rejects.toThrow("Only the bot's owner changes which Claude account it runs on.")
    }
    expect(update).not.toHaveBeenCalled()
  })
})
