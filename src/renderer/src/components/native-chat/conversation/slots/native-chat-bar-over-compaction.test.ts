import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'

let clock = 0
const row = (
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  presentation?: 'compaction'
): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text, ...(presentation ? { presentation } : {}) }]
})

const prompt = (id: string) => row(id, 'user', 'Tidy up the date helpers.')
const compaction = (id: string) => row(id, 'system', 'Context compacted', 'compaction')
const reply = (id: string) => row(id, 'assistant', 'Done, six tests added.')

/** A turn keyed by its prompt's id draws its settled bar under that prompt; any other key draws
 *  it above the turn's first row. */
function slotsOf(messages: NativeChatMessage[], turnOf: (message: NativeChatMessage) => string) {
  const turnKeys = messages.map(turnOf)
  const completedByTurn = Object.fromEntries(
    [...new Set(turnKeys)].map((turnKey) => [
      turnKey,
      { startedAt: 1, thinking: false, workedSeconds: 7 }
    ])
  )
  return buildNativeChatTranscriptSlots({
    messages,
    turnKeys,
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false
  })
}

function barMeetsCompactionById(slots: ReturnType<typeof slotsOf>): Record<string, boolean> {
  return Object.fromEntries(
    slots.flatMap((slot) =>
      slot.kind === 'message' && slot.status !== undefined
        ? [[slot.message.id, slot.barMeetsCompaction === true]]
        : []
    )
  )
}

describe('a turn bar right above a compaction row', () => {
  it('drops the rule only under the bar a compaction row directly follows', () => {
    // Turn 1 compacts right under its bar; turn 2's bar is followed by the agent's words.
    const messages = [prompt('p1'), compaction('c1'), prompt('p2'), reply('r2')]
    const turnOf = (message: NativeChatMessage) => (['p1', 'c1'].includes(message.id) ? 'p1' : 'p2')
    expect(barMeetsCompactionById(slotsOf(messages, turnOf))).toEqual({ p1: true, p2: false })
  })

  it('keeps the rule when the agent replies before compacting', () => {
    const messages = [prompt('p1'), reply('r1'), compaction('c1')]
    expect(barMeetsCompactionById(slotsOf(messages, () => 'p1'))).toEqual({ p1: false })
  })

  it('marks every bar over a compaction when a chat compacts again and again', () => {
    const messages = [prompt('p1'), compaction('c1'), prompt('p2'), compaction('c2')]
    const turnOf = (message: NativeChatMessage) => (message.id.endsWith('1') ? 'p1' : 'p2')
    expect(barMeetsCompactionById(slotsOf(messages, turnOf))).toEqual({ p1: true, p2: true })
  })

  it('drops the rule of a bar drawn above its own compaction row in a turn with no prompt', () => {
    // The agent compacted on its own: its turn's bar is drawn at the turn's first row.
    const messages = [compaction('c1'), reply('r1')]
    expect(barMeetsCompactionById(slotsOf(messages, () => 'auto'))).toEqual({ c1: true })
  })
})
