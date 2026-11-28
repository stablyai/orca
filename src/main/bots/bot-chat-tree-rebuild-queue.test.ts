// The one rebuild queued behind a bot's walk never installs an older ask over a newer base, and a full
// check made due while one runs is not pushed back by it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botChatInputsKey } from './bot-chat-tree-base'
import { BotChatTreeFullChecks } from './bot-chat-tree-full-checks'
import {
  CHAT,
  cleanupWalkHarnesses,
  insertDispatch,
  turn,
  walkHarness
} from './bot-chat-tree-index-walk.test-fixture'

afterEach(() => {
  cleanupWalkHarnesses()
  vi.restoreAllMocks()
})

describe('the rebuild queued behind a walk', () => {
  it('lets the newest ask win when it is the walk ahead again (A, then B, then A)', async () => {
    const h = walkHarness()
    h.setTitle('Alpha')
    const alphaKey = botChatInputsKey(h.inputs(h.bot))
    h.hold()
    const first = h.index.base(h.bot)
    await h.walkArrived(1)
    h.setTitle('Beta')
    const beta = h.index.base(h.bot)
    h.setTitle('Alpha')
    const alphaAgain = h.index.base(h.bot)
    h.release()

    const builds = await Promise.all([first, beta, alphaAgain])
    expect(builds.map((build) => build.inputsKey)).toEqual([alphaKey, alphaKey, alphaKey])
    expect(h.walksOfBot()).toHaveLength(1)
    expect((await h.index.base(h.bot)).inputsKey).toBe(alphaKey)
    expect(h.walksOfBot()).toHaveLength(1)
  })

  it('does not replay an older queued ask over the base a reset walked from newer inputs', async () => {
    const h = walkHarness()
    const removed = insertDispatch(h.db, CHAT)
    h.hold()
    const first = h.index.base(h.bot)
    await h.walkArrived(1)
    h.setTitle('Beta')
    const beta = h.index.base(h.bot)
    h.setTitle('Gamma')
    const gammaKey = botChatInputsKey(h.inputs(h.bot))
    // A reset: the walk ahead walks again, from the bot's inputs as they are then.
    h.db.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(removed)
    await turn()
    h.release()

    const [restarted, queued] = await Promise.all([first, beta])
    expect(restarted.inputsKey).toBe(gammaKey)
    expect(queued.inputsKey).toBe(gammaKey)
    expect(h.walksOfBot()).toHaveLength(2)
    expect((await h.index.base(h.bot)).inputsKey).toBe(gammaKey)
    expect(h.walksOfBot()).toHaveLength(2)
  })
})

describe('BotChatTreeFullChecks', () => {
  it('keeps a check made due while another ran due now, not an interval out', async () => {
    vi.useFakeTimers()
    let finish: (ms: number) => void = () => {}
    const verify = vi.fn(
      (_botId: string) =>
        new Promise<number>((resolve) => {
          finish = resolve
        })
    )
    const checks = new BotChatTreeFullChecks({ idle: () => true, now: () => Date.now(), verify })
    checks.track('bot-1')
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(verify).toHaveBeenCalledTimes(1)

    // A database swap while that check runs: the bot is due again.
    checks.dueAll()
    finish(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(verify).toHaveBeenCalledTimes(2)
    checks.dispose()
  })
})
