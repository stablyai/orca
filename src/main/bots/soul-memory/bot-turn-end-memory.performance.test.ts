// Perf contract for STA-29889 (#68487): a turn end on a bot with many launched peer chats must
// not fan out O(N) journal worker reads (`turnRanSince` / `sourcesAfter`), whether peers settled,
// never ended a turn, or are running concurrently.
import { describe, expect, it } from 'vitest'
import { parseBotMemoryFacts } from '../../../shared/bot-memory-lines'
import { asker, bot, edits, said } from './bot-memory-provenance.test-fixture'

const DANA = 'Slack, Dana <https://app.slack.com/client/T1/C1>'
const PEER_COUNT = 198

describe('STA-29889: bot turn-end peer journal reads stay O(1) worker requests', () => {
  it('text-only turn end with 200 launched chats skips 198 settled idle peers', async () => {
    const state = bot('')
    for (let i = 0; i < PEER_COUNT; i += 1) {
      const idle = state.conversation(`idle-${i}`)
      await idle.started()
      await idle.ended(said('earlier'), {
        kind: 'turn',
        turnId: `idle-t-${i}`,
        state: 'completed',
        requestedAt: 100 + i,
        completedAt: 150 + i
      })
    }
    const chat = state.conversation('chat')
    const slack = state.conversation('slack')
    await Promise.all([chat.started(), slack.started()])

    slack.running([
      said('remember X', asker('Dana')),
      { kind: 'turn', turnId: 'slack-t1', state: 'running', requestedAt: 1_000 },
      edits('- X')
    ])
    state.write('- X\n')
    state.resetCounts()

    await chat.ended(said('hi'), {
      kind: 'turn',
      turnId: 'chat-t1',
      state: 'completed',
      requestedAt: 1_005,
      completedAt: 1_010
    })

    // Only the single active overlapping peer (`slack`) is queried (plus 1 own `sourcesAfter` on
    // `chat`'s first turn end), never the 198 settled idle peers.
    expect(state.counts).toEqual({
      turnsRanSince: 1,
      peersChecked: 1,
      sourcesAfter: 1,
      sourcesAfterMany: 1,
      latestTurn: 1
    })
    expect(parseBotMemoryFacts(state.read()).map(({ text, source }) => [text, source])).toEqual([
      ['X', DANA]
    ])
    expect((await state.history()).map((row) => row.by)).toEqual([
      { kind: 'chat', sessionId: 'slack', source: DANA }
    ])
    await slack.ended({
      kind: 'turn',
      turnId: 'slack-t1',
      state: 'completed',
      requestedAt: 1_000,
      completedAt: 1_020
    })
    expect(await slack.started()).toBeNull()
    expect(await chat.started()).toContain('X')
  })
})
