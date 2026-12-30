import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { chatPaneKey } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import { settleReadTurnEnd } from './external-conversation-origin-turn-end'
import { TurnEndSettler } from './external-conversation-turn-state'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationEvent } from './external-conversation-events'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'

const sessionId = 'chat-1'
const paneKey = chatPaneKey(sessionId)
const link: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT',
  sessionId,
  agent: 'claude',
  paneKey,
  bot: { kind: 'bot', botId: 'bot-1' },
  createdAt: 0
}

// The send's time, then its handover once the turn runs; the host records the end later.
const SENT = 1_000
const HANDED_OVER = 1_400
const ENDED = 18_000

type Row = { state: 'working' | 'done' | 'blocked'; stateStartedAt: number }

// The chat's status row as its structured host publishes it.
const statusRow = ({ state, stateStartedAt }: Row): AgentStatusIpcPayload => ({
  paneKey,
  state,
  prompt: '',
  connectionId: null,
  receivedAt: stateStartedAt,
  stateStartedAt,
  structuredHost: 'owned'
})
// The message that opened the turn its host runs.
const openerItem = (itemId: string): AgentJournalRenderItem => ({
  itemId,
  revision: 0,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Go.' }] }
})

// The turn told at its send, then re-dated to its handover.
const told = (_chats: ChatTurns, show: (next: Row) => void) => {
  show({ state: 'working', stateStartedAt: SENT })
  show({ state: 'working', stateStartedAt: HANDED_OVER })
}

// A linked chat whose turn began as `begin` says, its end now being read.
function endedTurn(
  begin: (
    chats: ChatTurns,
    show: (next: Row) => void,
    hostRuns: (next: string, waits?: boolean) => void,
    end: () => void,
    put: (next: Row) => void
  ) => void = told
) {
  const events: ConversationEvent[] = []
  let row: Row = { state: 'working', stateStartedAt: SENT }
  // The message that opened the turn the host runs now.
  let opener = 'send-a'
  // Whether a delivery the chat took waits for a turn to name it.
  let waiting = false
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => ENDED,
    workerActivities: async () => null,
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => events.push(event),
    readHookRow: () => statusRow(row),
    pendingPrompt: () => null,
    chatTurnOrigin: () => 'delivery',
    // Published turn state lags the host's feed: the delivery still reads as the chat's.
    chatTurnDelivered: () => true,
    chatTurnDelivery: () => 'delivery-1',
    chatTurnWaiting: () => waiting,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => (opener ? openerItem(opener) : null),
    asyncQuestionOpener: () => null,
    keepAdoptedTurn: () => {},
    turnStartedAt: () => null
  })
  const show = (next: Row) => {
    row = next
    chats.observe(paneKey)
  }
  const starts = () => events.flatMap((event) => (event.kind === 'turn-started' ? [event.at] : []))
  // The host's turn end; its answer is still being read.
  const end = () =>
    chats.news({
      kind: 'turn-ended',
      sessionId,
      outcome: 'success',
      readTurn: () => new Promise<EndedChatTurn>(() => {}),
      at: ENDED
    })
  begin(
    chats,
    show,
    (next, waits = false) => {
      opener = next
      waiting = waits
    },
    end,
    (next) => {
      row = next
    }
  )
  waiting = false
  end()
  return { chats, show, starts, end }
}

describe('a chat turn’s status row after the turn ended', () => {
  it('tells no new turn from the ended turn’s own row, and tells the next real one', () => {
    const { show, starts } = endedTurn()
    expect(starts()).toEqual([SENT])
    // The row reads working once more under the ended turn's handover before it reads done.
    show({ state: 'working', stateStartedAt: HANDED_OVER })
    show({ state: 'working', stateStartedAt: SENT })
    expect(starts()).toEqual([SENT])
    show({ state: 'done', stateStartedAt: ENDED })
    show({ state: 'working', stateStartedAt: ENDED + 2_000 })
    expect(starts()).toEqual([SENT, ENDED + 2_000])
  })

  it('tells the host’s next turn whose row was read before the last turn’s end', () => {
    const { show, starts } = endedTurn((_chats, show, hostRuns) => {
      told(_chats, show)
      // The host ended the turn and began the next before its end was heard: the row reads working
      // under the next turn's date, still taken for the open turn.
      hostRuns('send-b')
      show({ state: 'working', stateStartedAt: ENDED + 100 })
    })
    expect(starts()).toEqual([SENT])
    show({ state: 'working', stateStartedAt: ENDED + 100 })
    expect(starts()).toEqual([SENT, ENDED + 100])
  })

  it('keeps the next turn running when its row came before the last turn’s end', () => {
    const { chats, show, starts } = endedTurn((_chats, show, hostRuns) => {
      told(_chats, show)
      // A follow-up waits; the row reads it working before the last turn's end is heard.
      hostRuns('send-b', true)
      show({ state: 'working', stateStartedAt: ENDED - 1_000 })
    })
    expect(starts()).toEqual([SENT, ENDED - 1_000])
    // The end heard belongs to the turn before: the follow-up's row is still a running turn.
    show({ state: 'working', stateStartedAt: ENDED - 1_000 })
    expect(
      chats.dates.leadWorking(
        paneKey,
        statusRow({ state: 'working', stateStartedAt: ENDED - 1_000 })
      )
    ).toBe(true)
    expect(chats.turnOf(paneKey)).toBe(ENDED - 1_000)
  })

  it('tells the host’s next turn after a turn the conversation took over mid-run', () => {
    const { show, starts } = endedTurn((chats, show, hostRuns, _end, put) => {
      // A new watch takes over the running turn from its row.
      put({ state: 'working', stateStartedAt: HANDED_OVER })
      chats.adopt(paneKey)
      // The host ends it and begins the next before the end is heard.
      hostRuns('send-b')
      show({ state: 'working', stateStartedAt: ENDED + 100 })
    })
    show({ state: 'working', stateStartedAt: ENDED + 100 })
    expect(starts()).toEqual([ENDED + 100])
  })

  it('ends the replaced turn, not the newer one, when a watch gap came between', () => {
    const { chats, show, starts } = endedTurn((chats, show, hostRuns, _end, put) => {
      told(chats, show)
      hostRuns('send-b', true)
      show({ state: 'working', stateStartedAt: ENDED - 1_000 })
      // The watch goes and comes back, taking over the newer turn from its row.
      chats.clear()
      put({ state: 'working', stateStartedAt: ENDED - 1_000 })
      chats.adopt(paneKey)
    })
    expect(starts()).toEqual([SENT, ENDED - 1_000])
    show({ state: 'working', stateStartedAt: ENDED - 1_000 })
    expect(chats.turnOf(paneKey)).toBe(ENDED - 1_000)
  })

  it('stays in step when a waiting delivery joins the running turn', () => {
    const { show, starts } = endedTurn((_chats, show, hostRuns) => {
      show({ state: 'working', stateStartedAt: SENT })
      // A follow-up waits and joins the same turn: the host still runs the first send's turn.
      hostRuns('send-a', true)
      show({ state: 'working', stateStartedAt: HANDED_OVER })
    })
    // The duplicate start predates this change; after the one end, no start comes back.
    show({ state: 'working', stateStartedAt: HANDED_OVER })
    expect(starts()).toEqual([SENT, HANDED_OVER])
  })
})

it('keeps turnBusy across async settling, clear(), close, reset(), throws, idle observe, and adopted leave-line order', async () => {
  const settled: string[] = []
  let row: Row = { state: 'working', stateStartedAt: SENT }
  let throwKeep = false
  const [noop, nil, yes, no] = [() => {}, () => null, () => true, () => false]
  let currentLink = link
  let opener: ReturnType<typeof openerItem> | null = openerItem('report-1')
  let reported = true
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: noop }),
    now: () => ENDED,
    workerActivities: async () => null,
    linkedFor: () => ({
      link: throwKeep ? { ...currentLink, adoptedTurn: { itemId: 'op-1', at: SENT } } : currentLink,
      workspace: { worktreeId: 'wt', sshHostId: null }
    }),
    emit: noop,
    readHookRow: () => statusRow(row),
    pendingPrompt: nil,
    chatTurnOrigin: () => 'local',
    chatTurnDelivered: no,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: no,
    runningTurnReported: () => reported,
    workLinks: async () => [],
    promptsAudience: yes,
    turnOpener: () => opener,
    asyncQuestionOpener: nil,
    keepAdoptedTurn: () => {
      if (throwKeep) {
        throw new Error('sync keep failure')
      }
    },
    turnStartedAt: nil,
    turnEndSettled: (id) => settled.push(id)
  })
  const endWith = (readTurn: () => Promise<EndedChatTurn>, at = ENDED) =>
    chats.news({ kind: 'turn-ended', sessionId, outcome: 'success', readTurn, at })
  const tick = () => new Promise((r) => setTimeout(r, 0))
  chats.observe(paneKey)
  expect(chats.turnBusy(paneKey)).toBe(true)

  let resolveTurn!: (turn: EndedChatTurn) => void
  row = { state: 'done', stateStartedAt: ENDED }
  endWith(() => new Promise<EndedChatTurn>((r) => void (resolveTurn = r)))
  expect([chats.turnOf(paneKey), chats.turnBusy(paneKey), settled]).toEqual([null, true, []])
  chats.clear()
  expect(chats.turnBusy(paneKey)).toBe(true)
  resolveTurn({ lastAssistantMessage: 'Worker finished.' })
  await tick()
  expect([chats.turnBusy(paneKey), settled]).toEqual([false, [link.externalId]])

  // Leaving working without an open turn still wakes turnEndSettled once turnBusy is false.
  row = { state: 'working', stateStartedAt: SENT }
  chats.observe(paneKey)
  row = { state: 'done', stateStartedAt: ENDED + 50 }
  chats.observe(paneKey)
  expect(settled).toEqual([link.externalId, link.externalId])

  row = { state: 'working', stateStartedAt: ENDED + 100 }
  chats.observe(paneKey)
  expect(chats.turnBusy(paneKey)).toBe(true)
  row = { state: 'done', stateStartedAt: ENDED + 200 }
  chats.news({ kind: 'closed', sessionId })
  expect([chats.turnBusy(paneKey), settled.length]).toEqual([false, 3])

  endWith(() => new Promise<EndedChatTurn>((r) => void (resolveTurn = r)), ENDED + 250)
  expect(chats.turnBusy(paneKey)).toBe(true)
  chats.reset()
  expect(chats.turnBusy(paneKey)).toBe(false)
  resolveTurn({ lastAssistantMessage: 'Old account.' })
  await tick()
  expect(settled.length).toBe(3)

  throwKeep = true
  expect(() => endWith(async () => ({}), ENDED + 300)).toThrow('sync keep failure')
  expect(chats.turnBusy(paneKey)).toBe(false)
  throwKeep = false

  let rejectTurn!: (error: Error) => void
  const warn = vi.spyOn(console, 'warn').mockImplementation(noop)
  endWith(() => new Promise<EndedChatTurn>((_r, rej) => void (rejectTurn = rej)), ENDED + 350)
  expect(chats.turnBusy(paneKey)).toBe(true)
  rejectTurn(new Error('journal failed'))
  await tick()
  expect([chats.turnBusy(paneKey), warn.mock.calls.length > 0]).toEqual([false, true])
  warn.mockRestore()

  // Relinking pane from thread A to thread B mid-settle notifies both threads when settle finishes.
  settled.length = 0
  endWith(() => new Promise<EndedChatTurn>((r) => void (resolveTurn = r)), ENDED + 400)
  const linkB: ExternalConversationLink = { ...link, externalId: 'T0TEAM:C0CHANNEL:2.0:U0BOT' }
  currentLink = linkB
  resolveTurn({ lastAssistantMessage: 'Finished for A.' })
  await tick()
  expect(settled).toEqual([link.externalId, linkB.externalId])
  currentLink = link

  const settler = new TurnEndSettler()
  let doneCalls = 0
  const a = settler.begin(paneKey, () => void (doneCalls += 1))
  const b = settler.begin(paneKey, () => void (doneCalls += 1))
  a.finish()
  a.finish()
  expect([settler.has(paneKey), doneCalls]).toEqual([true, 1])
  b.finish()
  expect([settler.has(paneKey), doneCalls]).toEqual([false, 2])

  const order: string[] = []
  let finishWorkers!: () => void
  const settledAdopted = settleReadTurnEnd({
    end: {
      ended: {
        kind: 'turn-ended',
        conversation: { source: 'telegram', externalId: 'chat-1' },
        worktreeId: 'wt',
        paneKey,
        turnId: null,
        stopReason: 'success',
        at: ENDED
      },
      news: {
        kind: 'turn-ended',
        sessionId,
        outcome: 'success',
        readTurn: async () => ({ opener: openerItem('adopted-op') }),
        at: ENDED
      },
      agent: 'claude',
      emit: () => order.push('emit'),
      turnFor: () => ({}),
      workersChecked: () => new Promise<void>((r) => void (finishWorkers = r)),
      current: yes,
      leave: { owed: false, settle: () => order.push('leave') }
    },
    linked: { link, workspace: { worktreeId: 'wt', sshHostId: null } },
    origin: 'local',
    paneKey,
    heard: false,
    persistedAdopted: { itemId: 'adopted-op', at: SENT },
    mirrored: null,
    links: async () => [],
    emitEndedTurn: async () => {},
    deps: { linkedFor: nil, promptsAudience: yes }
  })
  await new Promise((r) => setImmediate(r))
  expect(order).toEqual(['leave'])
  finishWorkers()
  await settledAdopted
  expect(order).toEqual(['leave', 'emit'])

  // A `/compact` typed in Orca ends untold: the chat is not busy after it, even one so quick that
  // its opener was never read, and the next turn ends as itself.
  reported = false
  settled.length = 0
  const { body } = openerItem('compact-1')
  const command = {
    ...openerItem('compact-1'),
    body: { ...body, command: { name: 'compact' } } as typeof body
  }
  for (const read of [command, null]) {
    opener = null
    row = { state: 'working', stateStartedAt: ENDED + 1_000 }
    chats.observe(paneKey)
    opener = read
    row = { state: 'working', stateStartedAt: ENDED + 1_100 }
    chats.observe(paneKey)
    chats.joined(paneKey, sessionId)
    void (read && chats.adopt(paneKey))
    opener = null
    row = { state: 'done', stateStartedAt: ENDED + 200 }
    chats.observe(paneKey)
    expect([chats.turnOf(paneKey), chats.turnBusy(paneKey)]).toEqual([null, false])
  }
  expect(settled).toEqual([link.externalId, link.externalId])
  opener = openerItem('typed-1')
  row = { state: 'working', stateStartedAt: ENDED + 2_000 }
  chats.observe(paneKey)
  endWith(async () => ({}), ENDED + 2_500)
  await tick()
  chats.observe(paneKey)
  expect(chats.turnBusy(paneKey)).toBe(false)
})
