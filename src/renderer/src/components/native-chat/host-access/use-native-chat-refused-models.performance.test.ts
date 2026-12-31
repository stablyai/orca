// @vitest-environment happy-dom
// Guards #97923: once a refusal is passed, unrelated row changes must not refilter the transcript or redraw user rows.
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'
import { AGENT_SESSION_UPDATE_CONTINUATION_NOTE } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { createNativeChatQuietSettledTurnsReader } from '#shared/native-chat/transcript/turns/native-chat-quiet-settled-turns'
import { useNativeChatRefusedModels } from './use-native-chat-refused-models'

const TARGET = { kind: 'local' } as const

function row(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, body, revision: 1, sequence: 1, observedAt: 1 }
}

const refusal = (itemId: string) =>
  row(itemId, {
    kind: 'status',
    ...agentSessionFailureWords(
      agentSessionFailureFact('modelUnavailable', {
        cliTooOld: { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' }
      }),
      { surface: 'row' }
    )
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
        backgroundWork: false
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
        backgroundWork: false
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
        backgroundWork: false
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
