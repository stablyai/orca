import { afterEach, describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  hostJournal,
  type ChatModelWaitJournal
} from '../runtime/orchestration/workers/turn-stops/chat-model-wait-journal'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BotChatStallWatch, type HungBotTurn } from './bot-chat-stall-watch'

const MIN = 60_000
const SESSION = 'bot-chat'

function rig() {
  let now = 0
  let timers: { at: number; run: () => void; live: boolean }[] = []
  let onItems: (items: AgentJournalRenderItem[]) => void = () => {}
  const emit = (items: AgentJournalRenderItem[]) => onItems(items)
  let seeded: (state: 'ready' | 'ended') => void = () => {}
  let retry = () => {}
  const journal: ChatModelWaitJournal = {
    observe: (_id, items, onSeed) => {
      onItems = (next) => items(next)
      seeded = onSeed
      return () => {}
    },
    observeRetries: (_id, onRetry) => {
      retry = onRetry
      return () => (retry = () => {})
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
  return { watch, hung, emit, item, advance, start, retry: () => retry() }
}

describe('a bot chat stall watch', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it.each([
    ['a child agent’s tool that was running when the journal reattached', undefined],
    ['that tool when a new turn began during the scan', 'new-turn'],
    ['a turn whose running tools could not be read when the journal reattached', 'scan-fails']
  ] as const)('never cuts %s', async (_name, scanCase) => {
    let scan: Promise<void> | undefined
    const turn: AgentJournalRenderItem = {
      itemId: 'turn',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: { kind: 'turn', turnId: 't1', state: 'running', startedAt: 0 },
      turnScope: { kind: 'thread' }
    }
    const childTool: AgentJournalRenderItem = {
      itemId: 'child-tool',
      revision: 1,
      sequence: 2,
      observedAt: 0,
      agentId: 'child-1',
      body: { kind: 'tool-call', name: 'bash', state: 'running', input: {} },
      turnScope: { kind: 'turn', turnItemId: 'child-turn' }
    }
    const journal = {
      reads: {
        runningTurn: async () => ({ item: turn }),
        visitItems: async (
          _options: unknown,
          visit: (
            id: string,
            sequence: number,
            body: unknown,
            attribution: unknown,
            item: unknown
          ) => void
        ) => {
          await scan
          if (scanCase === 'scan-fails') {
            throw new Error('tool scan failed')
          }
          visit(childTool.itemId, childTool.sequence, childTool.body, undefined, childTool)
        },
        item: async () => undefined
      }
    }
    let publish: (event: unknown) => void = () => {}
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the journal watch reads only these host calls.
      {
        observeRetries: () => () => {},
        observeConversationPublications: (
          _id: string,
          sink: { next: (event: unknown) => void }
        ) => {
          publish = sink.next
          return () => {}
        }
      } as never
    )
    let now = 0
    const timers: { at: number; run: () => void; live: boolean }[] = []
    const hung: HungBotTurn[] = []
    const watch = new BotChatStallWatch(
      { watches: () => true, hung: (_id, stalled) => hung.push(stalled) },
      hostJournal,
      (run, delayMs) => {
        const timer = { at: now + delayMs, run, live: true }
        timers.push(timer)
        return () => (timer.live = false)
      },
      () => now
    )
    watch.observe(SESSION, 'working')
    let read = () => {}
    scan = new Promise((resolve) => (read = resolve))
    publish({ kind: 'reset', journal })
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (scanCase === 'new-turn') {
      const next = { ...turn, itemId: 'turn-2', body: { ...turn.body, turnId: 't2' } }
      publish({ kind: 'commit', journal, commit: { publication: { items: [next] } } })
    }
    read()
    await new Promise((resolve) => setTimeout(resolve, 0))
    now = 60 * MIN
    for (const timer of timers.filter((t) => t.live && t.at <= now)) {
      timer.live = false
      timer.run()
    }
    expect(hung).toEqual([])
    watch.dispose()
  })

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

  it('never cuts an agent that keeps retrying a busy provider outside the journal', () => {
    const { hung, advance, start, retry } = rig()
    start()
    for (let i = 0; i < 6 * 25; i += 1) {
      advance(10_000)
      retry()
    }
    expect(hung).toEqual([])
    advance(11 * MIN)
    expect(hung).toEqual([{ turnItemId: 'turn', turnId: 't1' }])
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
