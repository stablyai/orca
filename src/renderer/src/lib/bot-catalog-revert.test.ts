import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { mascotAvatar } from '#shared/bot-avatar'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'

const mocks = vi.hoisted(() => ({
  callBotRpc: vi.fn(),
  endUpdateCalls: 0
}))

vi.mock('./bot-hosts', () => ({
  botHostTarget: vi.fn(),
  callBotRpc: (...args: unknown[]) => mocks.callBotRpc(...args),
  ownBotHost: () => ({ hostId: 'local' })
}))

vi.mock('./bot-host-refresh', () => ({
  beginBotHostUpdate: () => async () => {
    mocks.endUpdateCalls += 1
  },
  followBotHostNotices: vi.fn(),
  refreshBotHost: vi.fn(),
  refreshBots: vi.fn()
}))

import { updateBot } from './bot-catalog'
import { botWorkSaveKey, publishBots, readBotWorkSaves, readHostBots } from './bot-catalog-snapshot'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Bot One',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'bot-one',
    folderWorkspaceId: 'fw-1',
    agent: 'claude',
    avatar: mascotAvatar('K2'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    linearWorkspaces: [],
    github: null,
    google: false,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function currentBot(id = 'bot-1'): Bot | undefined {
  return readHostBots(LOCAL_EXECUTION_HOST_ID).find((entry) => entry.id === id)
}

describe('updateBot optimistic rollback', () => {
  beforeEach(() => {
    mocks.callBotRpc.mockReset()
    mocks.endUpdateCalls = 0
  })

  it('reverts back to the confirmed value when overlapping writes both fail (false -> true -> false)', async () => {
    const initial = makeBot({ id: 'bot-double-fail', paused: false })
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqA = deferred<{ bot: Bot }>()
    const reqB = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(reqA.promise).mockReturnValueOnce(reqB.promise)

    const pA = updateBot(initial, { paused: true })
    expect(currentBot(initial.id)?.paused).toBe(true)

    const pB = updateBot(initial, { paused: false })
    expect(currentBot(initial.id)?.paused).toBe(false)

    reqA.reject(new Error('A failed'))
    await expect(pA).rejects.toThrow('A failed')
    expect(currentBot(initial.id)?.paused).toBe(false)

    reqB.reject(new Error('B failed'))
    await expect(pB).rejects.toThrow('B failed')
    expect(currentBot(initial.id)?.paused).toBe(false)
  })

  it('keeps A when A succeeds and B fails, and keeps B when A fails and B succeeds', async () => {
    // A succeeds -> B fails
    const bot1 = makeBot({ id: 'bot-ok-fail', paused: false })
    publishBots([bot1], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqA1 = deferred<{ bot: Bot }>()
    const reqB1 = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(reqA1.promise).mockReturnValueOnce(reqB1.promise)

    const pA1 = updateBot(bot1, { paused: true })
    const pB1 = updateBot(bot1, { paused: false })
    expect(currentBot(bot1.id)?.paused).toBe(false)

    reqA1.resolve({ bot: { ...bot1, paused: true } })
    await pA1
    reqB1.reject(new Error('B failed'))
    await expect(pB1).rejects.toThrow('B failed')
    expect(currentBot(bot1.id)?.paused).toBe(true)

    // A fails -> B succeeds
    const bot2 = makeBot({ id: 'bot-fail-ok', name: 'Init', paused: false })
    publishBots([bot2], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqA2 = deferred<{ bot: Bot }>()
    const reqB2 = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(reqA2.promise).mockReturnValueOnce(reqB2.promise)

    const pA2 = updateBot(bot2, { paused: true })
    const pB2 = updateBot(bot2, { name: 'Updated' })
    expect(currentBot(bot2.id)?.paused).toBe(true)
    expect(currentBot(bot2.id)?.name).toBe('Updated')

    reqA2.reject(new Error('A failed'))
    await expect(pA2).rejects.toThrow('A failed')
    expect(currentBot(bot2.id)?.paused).toBe(false)
    expect(currentBot(bot2.id)?.name).toBe('Updated')

    reqB2.resolve({ bot: { ...bot2, name: 'Updated' } })
    await pB2
    expect(currentBot(bot2.id)?.paused).toBe(false)
    expect(currentBot(bot2.id)?.name).toBe('Updated')
  })

  it('handles out-of-order settlement when B finishes before A', async () => {
    // B fails first, then A succeeds -> A remains
    const bot1 = makeBot({ id: 'bot-ooo-1', name: 'Init' })
    publishBots([bot1], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqA1 = deferred<{ bot: Bot }>()
    const reqB1 = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(reqA1.promise).mockReturnValueOnce(reqB1.promise)

    const pA1 = updateBot(bot1, { name: 'A' })
    const pB1 = updateBot(bot1, { name: 'B' })
    expect(currentBot(bot1.id)?.name).toBe('B')

    reqB1.reject(new Error('B failed'))
    await expect(pB1).rejects.toThrow('B failed')
    expect(currentBot(bot1.id)?.name).toBe('A')

    reqA1.resolve({ bot: { ...bot1, name: 'A' } })
    await pA1
    expect(currentBot(bot1.id)?.name).toBe('A')

    // B succeeds first, then A fails -> B remains
    const bot2 = makeBot({ id: 'bot-ooo-2', name: 'Init', paused: false })
    publishBots([bot2], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqA2 = deferred<{ bot: Bot }>()
    const reqB2 = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(reqA2.promise).mockReturnValueOnce(reqB2.promise)

    const pA2 = updateBot(bot2, { paused: true })
    const pB2 = updateBot(bot2, { name: 'B' })

    reqB2.resolve({ bot: { ...bot2, name: 'B' } })
    await pB2
    reqA2.reject(new Error('A failed'))
    await expect(pA2).rejects.toThrow('A failed')
    expect(currentBot(bot2.id)?.paused).toBe(false)
    expect(currentBot(bot2.id)?.name).toBe('B')
  })

  it('restores nested objects and arrays (members, notifications) through publishBots/reuseEqualJson on failure', async () => {
    const initialMembers: Bot['members'] = [{ id: 'U-1', name: 'Alice', source: 'slack' }]
    const initialNotifications: Bot['notifications'] = {
      needsPermission: true,
      taskComplete: true,
      couldNotFinish: false
    }
    const initial = makeBot({
      id: 'bot-nested',
      members: initialMembers,
      notifications: initialNotifications
    })
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqMembers = deferred<{ bot: Bot }>()
    const reqNotifications = deferred<{ bot: Bot }>()
    mocks.callBotRpc
      .mockReturnValueOnce(reqMembers.promise)
      .mockReturnValueOnce(reqNotifications.promise)

    const pMembers = updateBot(initial, {
      addMembers: [{ id: 'U-2', name: 'Bob', source: 'slack' }]
    })
    const pNotif = updateBot(initial, {
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: true }
    })

    expect(currentBot(initial.id)?.members).toHaveLength(2)
    expect(currentBot(initial.id)?.notifications).toEqual({
      needsPermission: false,
      taskComplete: false,
      couldNotFinish: true
    })

    reqMembers.reject(new Error('members failed'))
    await expect(pMembers).rejects.toThrow('members failed')
    expect(currentBot(initial.id)?.members).toEqual(initialMembers)
    expect(currentBot(initial.id)?.notifications).toEqual({
      needsPermission: false,
      taskComplete: false,
      couldNotFinish: true
    })

    reqNotifications.reject(new Error('notifications failed'))
    await expect(pNotif).rejects.toThrow('notifications failed')
    expect(currentBot(initial.id)?.members).toEqual(initialMembers)
    expect(currentBot(initial.id)?.notifications).toEqual(initialNotifications)
  })

  it('restores absent/deleted optional keys on failure (slackMirror, projectId)', async () => {
    const initial = makeBot({ id: 'bot-optional-keys', projectId: 'proj-1' })
    expect(Object.hasOwn(initial, 'slackMirror')).toBe(false)
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    mocks.callBotRpc.mockRejectedValueOnce(new Error('mirror refused'))
    await expect(updateBot(initial, { slackMirror: false })).rejects.toThrow('mirror refused')
    expect(Object.hasOwn(currentBot(initial.id)!, 'slackMirror')).toBe(false)

    mocks.callBotRpc.mockRejectedValueOnce(new Error('project clear refused'))
    await expect(updateBot(initial, { projectId: null })).rejects.toThrow('project clear refused')
    expect(currentBot(initial.id)?.projectId).toBe('proj-1')
  })

  it('does not pollute Object.prototype when updates contains a __proto__ key', async () => {
    const initial = makeBot({ id: 'bot-proto' })
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    const malicious: BotUpdateParams['updates'] = JSON.parse('{"__proto__":{"polluted":1}}')
    mocks.callBotRpc.mockRejectedValueOnce(new Error('rejected'))

    await expect(updateBot(initial, malicious)).rejects.toThrow('rejected')
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false)
    expect('polluted' in {}).toBe(false)
  })

  it('does not poison the queue when applyBotUpdates throws (e.g. >200 members)', async () => {
    const existingMembers: Bot['members'] = Array.from({ length: 200 }, (_, i) => ({
      id: `U-${i}`,
      name: `Member ${i}`,
      source: 'slack' as const
    }))
    const initial = makeBot({ id: 'bot-member-limit', name: 'Before', members: existingMembers })
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    await expect(
      updateBot(initial, { addMembers: [{ id: 'U-overflow', name: 'Overflow', source: 'slack' }] })
    ).rejects.toThrow()
    expect(mocks.callBotRpc).not.toHaveBeenCalled()
    expect(currentBot(initial.id)?.members).toHaveLength(200)

    // Subsequent normal edits must still work and settle cleanly
    mocks.callBotRpc.mockResolvedValueOnce({ bot: { ...initial, name: 'After' } })
    await updateBot(initial, { name: 'After' })
    expect(currentBot(initial.id)?.name).toBe('After')

    mocks.callBotRpc.mockResolvedValueOnce({
      bot: { ...initial, name: 'After', slackMirror: false }
    })
    await updateBot(initial, { slackMirror: false })
    expect(currentBot(initial.id)?.slackMirror).toBe(false)
  })

  it('prevents an older out-of-order write A from overwriting newer confirmed write B', async () => {
    const initial = makeBot({ id: 'bot-seq-winner', name: 'Init', paused: false })
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqA = deferred<{ bot: Bot }>()
    const reqB = deferred<{ bot: Bot }>()
    const reqC = deferred<{ bot: Bot }>()
    mocks.callBotRpc
      .mockReturnValueOnce(reqA.promise)
      .mockReturnValueOnce(reqB.promise)
      .mockReturnValueOnce(reqC.promise)

    const pA = updateBot(initial, { name: 'A' })
    const pB = updateBot(initial, { name: 'B' })
    expect(currentBot(initial.id)?.name).toBe('B')

    // B succeeds before A settles
    reqB.resolve({ bot: { ...initial, name: 'B' } })
    await pB
    expect(currentBot(initial.id)?.name).toBe('B')

    // Starting C while A is still pending must keep name='B', not replay stale A='A'
    const pC = updateBot(initial, { paused: true })
    expect(currentBot(initial.id)?.name).toBe('B')
    expect(currentBot(initial.id)?.paused).toBe(true)

    // C fails -> paused reverts, name stays 'B'
    reqC.reject(new Error('C failed'))
    await expect(pC).rejects.toThrow('C failed')
    expect(currentBot(initial.id)?.name).toBe('B')
    expect(currentBot(initial.id)?.paused).toBe(false)

    // A finally succeeds -> older seq must not overwrite confirmed 'B'
    reqA.resolve({ bot: { ...initial, name: 'A' } })
    await pA
    expect(currentBot(initial.id)?.name).toBe('B')
  })

  it('preserves unrelated fields published by other paths (e.g. shares) when updateBot rolls back', async () => {
    const initial = makeBot({ id: 'bot-shares-preserve', paused: false })
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    const reqPause = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(reqPause.promise)

    const pPause = updateBot(initial, { paused: true })
    expect(currentBot(initial.id)?.paused).toBe(true)

    // Another code path publishes an updated `shares` list while `paused` is still in flight
    const updatedShares: Bot['shares'] = [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: 'acc-1',
        name: 'Sam',
        email: 'sam@example.com',
        addedAt: 1
      }
    ]
    const withShares: Bot = { ...currentBot(initial.id)!, shares: updatedShares }
    publishBots([withShares], undefined, LOCAL_EXECUTION_HOST_ID)
    expect(currentBot(initial.id)?.shares).toEqual(updatedShares)

    // `updateBot` fails -> only `paused` reverts; `shares` stays intact
    reqPause.reject(new Error('pause failed'))
    await expect(pPause).rejects.toThrow('pause failed')
    expect(currentBot(initial.id)?.paused).toBe(false)
    expect(currentBot(initial.id)?.shares).toEqual(updatedShares)
  })

  it('reverts codeWork and clears saving state when updateBot({ codeWork: "self" }) fails', async () => {
    const initial = makeBot({ id: 'bot-codework-set' })
    expect(Object.hasOwn(initial, 'codeWork')).toBe(false)
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    const req = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(req.promise)
    const saveKey = botWorkSaveKey(initial, 'codeWork')

    const promise = updateBot(initial, { codeWork: 'self' })
    expect(currentBot(initial.id)?.codeWork).toBe('self')
    expect(readBotWorkSaves().has(saveKey)).toBe(true)

    req.reject(new Error('codeWork refused'))
    await expect(promise).rejects.toThrow('codeWork refused')
    expect(Object.hasOwn(currentBot(initial.id)!, 'codeWork')).toBe(false)
    expect(currentBot(initial.id)?.codeWork).toBeUndefined()
    expect(readBotWorkSaves().has(saveKey)).toBe(false)
  })

  it('restores codeWork to "workers" when resetting it via codeWork: null fails', async () => {
    const initial = makeBot({ id: 'bot-codework-reset', codeWork: 'workers' })
    publishBots([initial], undefined, LOCAL_EXECUTION_HOST_ID)

    const req = deferred<{ bot: Bot }>()
    mocks.callBotRpc.mockReturnValueOnce(req.promise)
    const saveKey = botWorkSaveKey(initial, 'codeWork')

    const promise = updateBot(initial, { codeWork: null })
    expect(currentBot(initial.id)?.codeWork).toBeUndefined()
    expect(readBotWorkSaves().has(saveKey)).toBe(true)

    req.reject(new Error('reset refused'))
    await expect(promise).rejects.toThrow('reset refused')
    expect(currentBot(initial.id)?.codeWork).toBe('workers')
    expect(readBotWorkSaves().has(saveKey)).toBe(false)
  })
})
