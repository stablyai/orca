import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { BotMove } from '../../../shared/bots/moving/bot-move'
import { makeTestBot } from '../../../shared/bots/core/bot.test-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { remindAboutOldBots } from './bot-move-reminder'

const DAY = 24 * 60 * 60 * 1000
const old: BotMove = {
  id: 'm',
  role: 'old',
  peer: 'host-b',
  peerBot: 'reviewer',
  startedAt: 0,
  before: { name: 'reviewer', paused: false },
  packedAt: 0
}

/** One old bot; `during` changes the saved record or the questions while the update waits. */
function fakeRuntime(during: (state: { move: BotMove; asked?: number }) => void) {
  const state: { move: BotMove; asked?: number } = { move: old }
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async () => state.asked)
  const notices: string[] = []
  const bot = () =>
    makeTestBot({ id: 'b', name: 'reviewer (old)', folderWorkspaceId: 'f', move: state.move })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the runtime fields remindAboutOldBots and its owner notice read.
  const runtime = {
    bots: {
      list: () => [bot()],
      update: async (_id: string, edit: (current: Bot) => { move?: BotMove | null } | null) => {
        during(state)
        const updates = edit(bot())
        if (updates?.move) {
          state.move = updates.move
        }
      }
    },
    getOrchestrationDb: () => ({}),
    isWorkspaceNotificationMuted: () => false,
    requireStore: () => ({ getSettings: () => ({ notifications: {} }) }),
    dispatchOwnerNotice: (notice: { id: string }) => notices.push(notice.id)
  } as unknown as OrcaRuntimeService
  return { runtime, state, notices }
}

afterEach(() => vi.restoreAllMocks())

describe('the old bot reminder', () => {
  it('goes out 7 quiet days after the package left', async () => {
    const { runtime, state, notices } = fakeRuntime(() => {})
    await remindAboutOldBots(runtime, 7 * DAY)
    expect(notices).toEqual(['bot-move-old:b'])
    expect(state.move.role === 'old' && state.move.remindedAt).toBe(7 * DAY)
  })

  it('sends nothing for a keep or a question that landed after the list read', async () => {
    const kept = fakeRuntime((state) => {
      state.move = { ...old, keep: true }
    })
    await remindAboutOldBots(kept.runtime, 7 * DAY)
    expect(kept.notices).toEqual([])

    const asked = fakeRuntime((state) => {
      state.asked = 6 * DAY
    })
    await remindAboutOldBots(asked.runtime, 7 * DAY)
    expect(asked.notices).toEqual([])
  })
})
