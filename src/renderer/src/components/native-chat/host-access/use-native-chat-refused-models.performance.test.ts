// @vitest-environment happy-dom
// Guards #97923: once a refusal is passed, unrelated row changes must not refilter the transcript or redraw user rows.
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'
import { AGENT_SESSION_UPDATE_CONTINUATION_NOTE } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { selectStructuredAgentTurnBars } from '#shared/agent-session/view/structured-agent-session-turn-timing'
import { createNativeChatQuietSettledTurnsReader } from '#shared/native-chat/transcript/turns/native-chat-quiet-settled-turns'
import { useNativeChatRefusedModels } from './use-native-chat-refused-models'

const TARGET = { kind: 'local' } as const
const TOO_OLD = agentSessionFailureFact('modelUnavailable', {
  cliTooOld: { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' }
})

function row(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, body, revision: 1, sequence: 1, observedAt: 1 }
}

const refusal = (itemId: string) =>
  row(itemId, {
    kind: 'status',
    ...agentSessionFailureWords(TOO_OLD, { surface: 'row' })
  })

const person = (itemId: string) =>
  row(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Go on' }] })

it.each([300, 3_000])('keeps one answer across %i unrelated row changes', (updates) => {
  const refused = [refusal('refused-1'), person('next'), refusal('refused-2')]
  const { result, rerender } = renderHook(
    ({ journalItems }) =>
      useNativeChatRefusedModels({
        target: TARGET,
        sessionId: 'chat',
        journalItems,
        submissions: [],
        backgroundWork: false,
        isWorking: false
      }),
    { initialProps: { journalItems: refused } }
  )
  let models = result.current
  let hidden = models?.hiddenRows
  let newModels = 0
  let newHidden = 0
  expect([...(hidden ?? [])]).toEqual(['refused-1'])
  for (let i = 0; i < updates; i++) {
    rerender({
      journalItems: [...refused, row(`status-${i}`, { kind: 'status', text: 'Working' })]
    })
    newModels += result.current === models ? 0 : 1
    newHidden += result.current?.hiddenRows === hidden ? 0 : 1
    models = result.current
    hidden = models?.hiddenRows
  }
  expect({ newModels, newHidden }).toEqual({ newModels: 0, newHidden: 0 })

  rerender({ journalItems: [...refused, person('later')] })
  expect([...(result.current?.hiddenRows ?? [])]).toEqual(['refused-1', 'refused-2'])
})

const TURN = 'refused-turn'
const inTurn = (item: AgentJournalRenderItem): AgentJournalRenderItem => ({
  ...item,
  turnScope: { kind: 'turn', turnItemId: TURN }
})

it.each([300, 3_000])('reads no history for a status that changes %i times', (updates) => {
  let walks = 0
  // Any pass over the list, not a look at one position, counts.
  const counted = (rows: AgentJournalRenderItem[]) =>
    Object.assign(rows, {
      [Symbol.iterator]: () => (walks++, Array.prototype.values.call(rows)),
      forEach: (visit: (item: AgentJournalRenderItem, index: number) => void) => {
        walks++
        Array.prototype.forEach.call(rows, visit)
      }
    })
  const working = (text: string) => row('working', { kind: 'status', text })
  const history = [
    person('first'),
    row(TURN, { kind: 'turn', turnId: 't', state: 'completed', userItemId: 'first' }),
    inTurn(refusal('refused')),
    person('next')
  ]
  const readTurns = createNativeChatQuietSettledTurnsReader()
  const settled = new Map([['first', { startedAt: 1, workedSeconds: 0 }]])
  const submissions: never[] = []
  const { result, rerender } = renderHook(
    ({ journalItems }) => {
      const models = useNativeChatRefusedModels({
        target: TARGET,
        sessionId: 'chat',
        journalItems,
        submissions,
        backgroundWork: false,
        isWorking: false
      })
      const journal = { items: journalItems, submissions }
      return { models, turns: readTurns(settled, journal, [...(models?.quietTurns ?? [])]) }
    },
    { initialProps: { journalItems: counted([...history, working('0')]) } }
  )
  const before = result.current
  expect(before.turns.get('first')).toBeNull()
  walks = 0
  let rows: AgentJournalRenderItem[] = counted([...history, working('0')])
  rerender({ journalItems: rows })
  const stringify = vi.spyOn(JSON, 'stringify')
  walks = 0
  for (let i = 1; i <= updates; i++) {
    const next = counted([...history, working(String(i))])
    noteRevisedInPlace(next, rows, [history.length])
    rerender({ journalItems: next })
    rows = next
  }
  const serialized = stringify.mock.calls.length
  stringify.mockRestore()
  expect({ walks, serialized }).toEqual({ walks: 0, serialized: 0 })
  expect(result.current).toEqual(before)
  expect(result.current.models).toBe(before.models)
  expect(result.current.turns).toBe(before.turns)

  const refusedAgain = counted([...history, refusal('working')])
  noteRevisedInPlace(refusedAgain, rows, [history.length])
  rerender({ journalItems: refusedAgain })
  expect(result.current.models?.waiting?.rowId).toBe('working')
})

// Else "Waiting for Claude…" stands alone, then drops when the line comes in above it.
it('holds the wait for Claude until the chat says it was asked to continue', () => {
  const asked = row('asked', {
    kind: 'message',
    role: 'user',
    origin: 'restart-continuation',
    blocks: [{ type: 'text', text: 'Do that request now.' }]
  })
  const note = row('note', { kind: 'status', text: AGENT_SESSION_UPDATE_CONTINUATION_NOTE })
  const running = row('turn', { kind: 'turn', turnId: 't', state: 'running' })
  const refused = [person('first'), inTurn(refusal('refused'))]
  const { result, rerender } = renderHook(
    ({ journalItems }) =>
      useNativeChatRefusedModels({
        target: TARGET,
        sessionId: 'chat',
        journalItems,
        submissions: [],
        backgroundWork: false,
        isWorking: false
      })?.waiting,
    { initialProps: { journalItems: refused } }
  )
  expect(result.current).toMatchObject({ goingOn: false, shows: 'offer' })
  for (const sent of [[asked], [asked, running]]) {
    rerender({ journalItems: [...refused, ...sent] })
    expect(result.current).toMatchObject({ goingOn: true, shows: 'landing', rowId: 'refused' })
  }
  rerender({ journalItems: [...refused, asked, note, running] })
  expect(result.current).toBeNull()
  // A person's own message is waited on at once.
  rerender({ journalItems: [...refused, person('mine')] })
  expect(result.current).toBeNull()
})

// Else "Send again" stands right above "Waiting for Claude…", as if the message already went.
it('offers Send again only once the agent stops working, keeping one answer without it', () => {
  const unsent = person(agentJournalSubmissionKey('unsent'))
  const submissions: AgentJournalSubmission[] = [
    {
      clientMessageId: 'unsent',
      fence: 1,
      payloadFingerprint: 'f',
      providerItemId: null,
      submittedAt: 1,
      resolvedAt: 1,
      dispatchState: 'rejected',
      ...agentSessionFailureWords(TOO_OLD, { surface: 'rejection' })
    }
  ]
  const { result, rerender } = renderHook(
    (props: {
      journalItems: AgentJournalRenderItem[]
      isWorking: boolean
      backgroundWork: boolean
    }) => useNativeChatRefusedModels({ target: TARGET, sessionId: 'chat', submissions, ...props }),
    { initialProps: { journalItems: [unsent], isWorking: false, backgroundWork: true } }
  )
  const journalItems = [unsent]
  expect(result.current?.waiting).toMatchObject({ goesOn: 'unsent', sendAgain: null })
  rerender({ journalItems, isWorking: true, backgroundWork: false })
  expect(result.current?.waiting).toMatchObject({ goesOn: 'unsent', sendAgain: null })
  rerender({ journalItems, isWorking: false, backgroundWork: false })
  expect(result.current?.waiting?.sendAgain).toMatchObject({ busy: false })

  const passed = [unsent, person('next')]
  rerender({ journalItems: passed, isWorking: false, backgroundWork: false })
  const idle = result.current
  rerender({ journalItems: passed, isWorking: true, backgroundWork: false })
  expect(result.current).toBe(idle)
})

it.each([300, 3_000])(
  'avoids cloning fresh timing maps across %i status revisions while keeping real outcome changes',
  (updates) => {
    const completed = (
      itemId: string,
      userItemId: string,
      outcome: 'failure' | 'success',
      completedAt = 501
    ) =>
      row(itemId, {
        kind: 'turn',
        turnId: itemId,
        state: 'completed',
        userItemId,
        startedAt: 1,
        completedAt,
        outcome
      })
    const settledCount = updates / 3
    const history: AgentJournalRenderItem[] = [
      person('first'),
      completed(TURN, 'first', 'failure'),
      inTurn(refusal('refused')),
      person('next')
    ]
    for (let j = 1; j < settledCount; j++) {
      history.push(person(`u${j}`), completed(`t${j}`, `u${j}`, 'success'))
    }
    const working = (text: string) => row('working', { kind: 'status', text })
    const readTurns = createNativeChatQuietSettledTurnsReader()
    const submissions: never[] = []
    let mapCopies = 0
    let copiedEntries = 0
    const countCopies = (
      turns: ReturnType<typeof selectStructuredAgentTurnBars>['settledTurns']
    ) => {
      const iter = turns[Symbol.iterator].bind(turns)
      const entries = turns.entries.bind(turns)
      const forEach = turns.forEach.bind(turns)
      return Object.assign(turns, {
        [Symbol.iterator]() {
          mapCopies++
          copiedEntries += turns.size
          return iter()
        },
        entries() {
          mapCopies++
          copiedEntries += turns.size
          return entries()
        },
        forEach(
          callbackfn: Parameters<typeof turns.forEach>[0],
          thisArg?: Parameters<typeof turns.forEach>[1]
        ) {
          mapCopies++
          copiedEntries += turns.size
          return forEach(callbackfn, thisArg)
        }
      })
    }

    let rows = [...history, working('0')]
    let latest = readTurns(
      selectStructuredAgentTurnBars(rows, submissions, null).settledTurns,
      { items: rows, submissions },
      [TURN]
    )
    expect(latest.size).toBe(settledCount)
    expect(latest.get('first')).toBeNull()
    expect(latest.has('first')).toBe(true)
    expect(latest.get('u1')?.verdict).toBe('success')

    for (let i = 1; i <= updates; i++) {
      const next = [...history, working(String(i))]
      noteRevisedInPlace(next, rows, [history.length])
      const { settledTurns } = selectStructuredAgentTurnBars(next, submissions, null)
      latest = readTurns(countCopies(settledTurns), { items: next, submissions }, [TURN])
      rows = next
    }
    expect({ mapCopies, copiedEntries }).toEqual({ mapCopies: 0, copiedEntries: 0 })
    expect(latest.get('first')).toBeNull()
    expect(latest.get('u1')?.verdict).toBe('success')
    expect(new Map(latest).get('first')).toBeNull()
    expect(new Map(latest).get('u1')?.verdict).toBe('success')

    // Real outcome changes on other turns stay visible while the quiet turn stays hidden.
    const changed = [
      ...history.slice(0, -1),
      completed(`t${settledCount - 1}`, `u${settledCount - 1}`, 'failure', 5001),
      person('added'),
      completed('t-added', 'added', 'success', 3001),
      working('done')
    ]
    const afterChange = readTurns(
      selectStructuredAgentTurnBars(changed, submissions, null).settledTurns,
      { items: changed, submissions },
      [TURN]
    )
    expect(afterChange.get('first')).toBeNull()
    expect(afterChange.get(`u${settledCount - 1}`)).toMatchObject({
      verdict: 'failure',
      workedSeconds: 5
    })
    expect(afterChange.get('added')).toMatchObject({ verdict: 'success', workedSeconds: 3 })

    // Leaving quiet restores the turn's real settled outcome.
    const unquiet = readTurns(
      selectStructuredAgentTurnBars(changed, submissions, null).settledTurns,
      { items: changed, submissions },
      []
    )
    expect(unquiet.get('first')?.verdict).toBe('failure')
  }
)

it.each([100, 1_000])(
  'deduplicates %i distinct quiet turns without quadratic array scans',
  (quietCount) => {
    const completed = (itemId: string, userItemId: string, outcome: 'failure' | 'success') =>
      row(itemId, {
        kind: 'turn',
        turnId: itemId,
        state: 'completed',
        userItemId,
        startedAt: 1,
        completedAt: 501,
        outcome
      })
    const history: AgentJournalRenderItem[] = []
    const quietTurns: string[] = []
    for (let i = 0; i < quietCount; i++) {
      const userId = `u${i}`
      const turnId = `t${i}`
      history.push(person(userId), completed(turnId, userId, 'failure'))
      quietTurns.push(turnId)
    }
    history.push(person('kept'), completed('t-kept', 'kept', 'success'))
    const working = (text: string) => row('working', { kind: 'status', text })
    const submissions: never[] = []
    const readTurns = createNativeChatQuietSettledTurnsReader()

    const rows = [...history, working('0')]
    const initialSettled = selectStructuredAgentTurnBars(rows, submissions, null).settledTurns
    const first = readTurns(initialSettled, { items: rows, submissions }, quietTurns)
    expect(first.get('u0')).toBeNull()
    expect(first.get(`u${quietCount - 1}`)).toBeNull()
    expect(first.get('kept')?.verdict).toBe('success')

    const next = [...history, working('1')]
    noteRevisedInPlace(next, rows, [history.length])
    const freshSettled = selectStructuredAgentTurnBars(next, submissions, null).settledTurns

    let includesCalls = 0
    let includesPositions = 0
    const origIncludes = Array.prototype.includes
    const includesSpy = vi.spyOn(Array.prototype, 'includes').mockImplementation(function (
      this: unknown[],
      searchElement: unknown,
      fromIndex?: number
    ) {
      includesCalls++
      includesPositions += this.length
      return origIncludes.call(this, searchElement, fromIndex)
    })
    let updated: ReturnType<typeof readTurns>
    let reused: ReturnType<typeof readTurns>
    try {
      updated = readTurns(freshSettled, { items: next, submissions }, [
        ...quietTurns,
        quietTurns[0]!,
        'missing-turn'
      ])
      reused = readTurns(freshSettled, { items: next, submissions }, quietTurns)
    } finally {
      includesSpy.mockRestore()
    }
    expect({ includesCalls, includesPositions }).toEqual({ includesCalls: 0, includesPositions: 0 })
    expect(updated.get('u0')).toBeNull()
    expect(updated.get(`u${quietCount - 1}`)).toBeNull()
    expect(updated.get('kept')?.verdict).toBe('success')
    expect(reused).toBe(updated)
  }
)
