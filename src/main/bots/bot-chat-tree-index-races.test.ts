// What can land while a chat-tree rebuild's walk is out on the orchestration reader: a slow walk, newer
// inputs, a record commit, a full check's own walk, and a full check that fails.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botChatInputsKey } from './bot-chat-tree-base'
import { BotChatTreeFullChecks } from './bot-chat-tree-full-checks'
import {
  CHAT,
  chatRecord,
  cleanupWalkHarnesses,
  insertDispatch,
  turn,
  walkHarness
} from './bot-chat-tree-index-walk.test-fixture'

const SIDE_CHAT = testOrcaSessionId('side-chat-session')

afterEach(() => {
  cleanupWalkHarnesses()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the walk has its own read budget', () => {
  it('lands a walk slower than the default budget without retiring the shared thread', async () => {
    // Only timeouts are faked: the in-process thread still answers on its own turn.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = walkHarness({ readTimeoutMs: 50, walkTimeoutMs: 5_000 })
    const dispatch = insertDispatch(h.db, CHAT)
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    // Four of the default 50 ms budgets pass before the answer does.
    await vi.advanceTimersByTimeAsync(200)
    h.release()

    expect((await reading).placement.has(dispatch)).toBe(true)
    // The connector's read still has its thread: none was killed and none respawned.
    await expect(
      h.client.read(h.db, 'connectorWorkerCandidates', { sessionIds: [], now: 0 })
    ).resolves.toBeDefined()
    expect(h.controls.spawned).toBe(1)
  })
})

describe('a read that needs newer inputs during a walk', () => {
  it('queues exactly one more walk, from the newest inputs, shared by every such read', async () => {
    const h = walkHarness()
    insertDispatch(h.db, CHAT)
    const olderKey = botChatInputsKey(h.inputs(h.bot))
    h.hold()
    const older = h.index.base(h.bot)
    await h.walkArrived(1)
    h.setTitle('Renamed thread')
    const newerKey = botChatInputsKey(h.inputs(h.bot))
    const newer = [h.index.base(h.bot), h.index.base(h.bot)]
    h.release()

    const [first, second, third] = await Promise.all([older, ...newer])
    expect(h.walksOfBot()).toHaveLength(2)
    expect(first!.inputsKey).toBe(olderKey)
    expect(second!.inputsKey).toBe(newerKey)
    expect(third).toBe(second)
  })
})

describe('a record commit during a walk', () => {
  it('is read again once the base is kept, with no second walk', async () => {
    const h = walkHarness()
    h.commit(chatRecord(SIDE_CHAT, 'Draft'))
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    h.commit(chatRecord(SIDE_CHAT, 'Release notes'))
    h.release()

    expect((await reading).chats.get(SIDE_CHAT)?.title).toBe('Release notes')
    expect((await h.index.base(h.bot)).chats.get(SIDE_CHAT)?.title).toBe('Release notes')
    expect(h.walksOfBot()).toHaveLength(1)
  })

  it('that moves a record out of the home walks again before the read gets its base', async () => {
    const h = walkHarness()
    h.commit(chatRecord(SIDE_CHAT, 'Draft'))
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    h.commit(chatRecord(SIDE_CHAT, 'Draft', folderWorkspaceKey('elsewhere')))
    h.release()

    expect((await reading).chats.has(SIDE_CHAT)).toBe(false)
    expect(h.walksOfBot()).toHaveLength(2)
    // What it kept is good: the next read walks nothing.
    expect((await h.index.base(h.bot)).chats.has(SIDE_CHAT)).toBe(false)
    expect(h.walksOfBot()).toHaveLength(2)
  })

  it('walks again from a store reopened during the walk, never handing back its old chats', async () => {
    const h = walkHarness()
    const reopenedChat = testOrcaSessionId('reopened-chat-session')
    h.commit(chatRecord(SIDE_CHAT, 'Old store chat'))
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    h.reopenStore([chatRecord(reopenedChat, 'New store chat')])
    h.release()

    const build = await reading
    expect(build.chats.has(SIDE_CHAT)).toBe(false)
    expect(build.chats.get(reopenedChat)?.title).toBe('New store chat')
    expect(h.walksOfBot()).toHaveLength(2)
    // What it kept is the new store's: the next read walks nothing.
    expect(await h.index.base(h.bot)).toBe(build)
    expect(h.walksOfBot()).toHaveLength(2)
  })

  it('that adds a chat to the home reaches the read that waited on that walk', async () => {
    const h = walkHarness()
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    h.commit(chatRecord(SIDE_CHAT, 'New chat'))
    // The notice's read joins the walk in flight.
    const noticed = h.index.base(h.bot)
    h.release()

    const [first, second] = await Promise.all([reading, noticed])
    expect(first.chats.get(SIDE_CHAT)?.title).toBe('New chat')
    expect(second).toBe(first)
    expect(h.walksOfBot()).toHaveLength(2)
  })
})

describe('the full check', () => {
  it('gives no verdict when the kept base took a change during its walk', async () => {
    const h = walkHarness()
    await h.index.base(h.bot)
    h.hold()
    const checking = h.index.verify(h.bot.id)
    await h.walkArrived(2)
    insertDispatch(h.db, CHAT)
    await turn()
    h.release()

    expect(await checking).toMatchObject({ drift: false })
    expect(h.index.drift).toMatchObject({ count: 0, fullChecks: 0 })
  })

  it('still reports a Dispatch the kept base never heard of', async () => {
    const h = walkHarness()
    await h.index.base(h.bot)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.db.withoutWorkerStatusNotice(() => insertDispatch(h.db, CHAT))

    expect(await h.index.verify(h.bot.id)).toMatchObject({ drift: true })
    expect(h.index.drift).toMatchObject({ count: 1, fullChecks: 1 })
    expect(h.notices).toContainEqual({ botIds: [h.bot.id], kinds: ['chats', 'workers'] })
  })

  it('skips the whole-host build when the host is no longer quiet', async () => {
    let quiet = true
    const h = walkHarness({ idle: () => quiet })
    await h.index.base(h.bot)
    quiet = false

    expect(await h.index.verify(h.bot.id)).toEqual({ drift: false, ms: 0 })
    expect(h.walksOfBot()).toHaveLength(1)
  })

  it('arms again after a check that failed, as after one over its budget', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const verify = vi
      .fn<(botId: string) => Promise<number>>()
      .mockRejectedValueOnce(new Error('the walk failed'))
      .mockResolvedValue(1)
    const checks = new BotChatTreeFullChecks({ idle: () => true, now: () => Date.now(), verify })
    checks.track('bot-1')

    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(verify).toHaveBeenCalledTimes(1)
    // A failed check doubles the interval rather than leaving the chain stuck.
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(verify).toHaveBeenCalledTimes(2)
    checks.dispose()
  })
})
