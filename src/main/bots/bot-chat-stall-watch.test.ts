import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ChatModelWaitJournal } from '../runtime/orchestration/workers/turn-stops/chat-model-wait-journal'
import { BotChatStallWatch, type HungBotTurn } from './bot-chat-stall-watch'

const MIN = 60_000
const SESSION = 'bot-chat'

function rig() {
  let now = 0
  let timers: { at: number; run: () => void; live: boolean }[] = []
  let onItems: (items: AgentJournalRenderItem[]) => void = () => {}
  const emit = (items: AgentJournalRenderItem[]) => onItems(items)
  let seeded: (state: 'ready' | 'ended') => void = () => {}
  const journal: ChatModelWaitJournal = {
    observe: (_id, items, onSeed) => {
      onItems = (next) => items(next)
      seeded = onSeed
      return () => {}
    }
  }
  const hung: HungBotTurn[] = []
  const watch = new BotChatStallWatch(
    { watches: () => true, hung: (_id, turn) => hung.push(turn) },
    journal,
    (run, delayMs) => {
      const timer = { at: now + delayMs, run, live: true }
      timers.push(timer)
      return () => (timer.live = false)
    },
    () => now
  )
  let revision = 0
  const item = (itemId: string, body: AgentJournalItemBody): AgentJournalRenderItem => ({
    itemId,
    revision: ++revision,
    body,
    sequence: revision,
    observedAt: now,
    turnScope: itemId === 'turn' ? { kind: 'thread' } : { kind: 'turn', turnItemId: 'turn' }
  })
  /** Moves the clock, running each timer that comes due on the way. */
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) {
        break
      }
      now = Math.max(now, due.at)
      due.live = false
      due.run()
    }
    timers = timers.filter((t) => t.live)
    now = end
  }
  const start = () => {
    watch.observe(SESSION, 'working')
    emit([item('turn', { kind: 'turn', turnId: 't1', state: 'running', startedAt: 0 })])
    seeded('ready')
  }
  return { watch, hung, emit, item, advance, start }
}

describe('a bot chat stall watch', () => {
  it('reports a turn silent for 10 minutes with no tool running, once', () => {
    const { hung, advance, start } = rig()
    start()
    advance(9 * MIN)
    expect(hung).toEqual([])
    advance(2 * MIN)
    expect(hung).toEqual([{ turnItemId: 'turn', turnId: 't1' }])
    advance(60 * MIN)
    expect(hung).toHaveLength(1)
  })

  it('no longer calls a reported turn hung once a tool starts on it', () => {
    const { watch, hung, emit, item, advance, start } = rig()
    start()
    advance(11 * MIN)
    const turn = hung[0]!
    expect(watch.stillHung(SESSION, turn)).toBe(true)
    emit([item('tool', { kind: 'tool-call', name: 'bash', state: 'running', input: {} })])
    expect(watch.stillHung(SESSION, turn)).toBe(false)
  })

  it('reports the same turn again once it goes silent again after new activity', () => {
    const { hung, emit, item, advance, start } = rig()
    start()
    advance(11 * MIN)
    emit([item('reply', { kind: 'message', role: 'assistant', blocks: [] })])
    advance(11 * MIN)
    expect(hung).toEqual([
      { turnItemId: 'turn', turnId: 't1' },
      { turnItemId: 'turn', turnId: 't1' }
    ])
  })

  it('never cuts a long tool run', () => {
    const { hung, emit, item, advance, start } = rig()
    start()
    emit([item('tool', { kind: 'tool-call', name: 'bash', state: 'running', input: {} })])
    advance(120 * MIN)
    expect(hung).toEqual([])
  })

  it('never cuts a slow turn that still streams', () => {
    const { hung, emit, item, advance, start } = rig()
    start()
    for (let i = 0; i < 12; i += 1) {
      advance(9 * MIN)
      emit([item('reply', { kind: 'message', role: 'assistant', blocks: [] })])
    }
    expect(hung).toEqual([])
  })

  it('never cuts a turn waiting on a person', () => {
    const { watch, hung, emit, item, advance, start } = rig()
    start()
    emit([
      item('ask', {
        kind: 'approval',
        title: 'Run it?',
        detail: null,
        options: [],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      })
    ])
    advance(60 * MIN)
    watch.observe(SESSION, 'attention')
    advance(60 * MIN)
    expect(hung).toEqual([])
  })
})
