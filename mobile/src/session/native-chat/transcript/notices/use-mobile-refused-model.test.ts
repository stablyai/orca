import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { structuredAgentSessionStartFailureRowIdentity } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_UPDATE_CONTINUATION_NOTE } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { useMobileRefusedModel } from './use-mobile-refused-model'

const host = vi.hoisted(() => ({ capable: true, reads: false }))
vi.mock('../../../../worktree/execution-hosts/use-route-capability', () => ({
  useOptionalRouteCapability: () => host.capable
}))
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { addEventListener: vi.fn() }
}))
vi.mock('../../input/session-options/use-mobile-model-cli-update', () => ({
  useOwnModelCli: () => ({ cli: null, runKey: '', client: null, online: false }),
  useModelCliAnswer: (_own: unknown, _busy: boolean, reads: boolean) => {
    host.reads = reads
    return { answer: undefined, refused: false, confirmed: false }
  }
}))

type View = ReturnType<typeof useMobileRefusedModel>
let renderer: ReactTestRenderer | null = null
afterEach(() => act(() => renderer?.unmount()))

const row = (itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem => ({
  itemId,
  body,
  revision: 1,
  sequence: 1,
  observedAt: 1
})
const person = (itemId: string) =>
  row(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Go on' }] })
const tooOld = (agent: 'claude' | 'codex') =>
  agentSessionFailureFact('modelUnavailable', {
    cliTooOld: { model: 'The model', agent, minVersion: '2.1.280' }
  })
const reason = (itemId: string, agent: 'claude' | 'codex') =>
  row(itemId, { kind: 'status', ...agentSessionFailureWords(tooOld(agent), { surface: 'row' }) })

let view: View | undefined
function read(
  items: AgentJournalRenderItem[],
  submissions: AgentJournalSubmission[] = [],
  { backgroundWork = false, isWorking = false } = {}
): View {
  const journal = { items, submissions }
  function Harness() {
    view = useMobileRefusedModel({
      journal,
      settledTurns: null,
      sessionId: 'chat',
      modelCli: null,
      backgroundWork,
      isWorking
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
  return view!
}

const UNSENT = agentJournalSubmissionKey('unsent')
const unsent = (agent: 'claude' | 'codex'): AgentJournalSubmission => ({
  clientMessageId: 'unsent',
  fence: 1,
  payloadFingerprint: 'f',
  providerItemId: null,
  submittedAt: 1,
  resolvedAt: 1,
  dispatchState: 'rejected',
  ...agentSessionFailureWords(tooOld(agent), { surface: 'rejection' })
})
const REASON = agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity('start'))

// Hiding the only row that says why would lose the refusal beside a turn that still says it failed.
it.each([
  ['claude', true, ['refused'], UNSENT, [REASON]],
  ['codex', true, [], REASON, []],
  ['claude', false, [], REASON, []]
] as const)(
  'takes over a refusal of %s only where the computer goes on (%s)',
  (agent, capable, passed, waitingRow, waitingHidden) => {
    host.capable = capable
    expect([...read([reason('refused', agent), person('next')]).hiddenRows]).toEqual(passed)

    const waiting = read([person(UNSENT), reason(REASON, agent)], [unsent(agent)])
    expect([...waiting.hiddenRows]).toEqual(waitingHidden)
    expect(waiting.refused?.rowId).toBe(waitingRow)
  }
)

it('asks the computer about its CLI only while the refusal is on screen', () => {
  host.capable = true
  const { refused } = read([person('first'), reason('refused', 'claude')])
  expect(host.reads).toBe(false)
  act(() => refused?.onSeen(true))
  expect(host.reads).toBe(true)
  act(() => refused?.onSeen(false))
  expect(host.reads).toBe(false)
})

// Else "Waiting for Claude…" stands alone, then drops when the line comes in above it.
it('holds the wait for Claude until the chat says it was asked to continue', () => {
  host.capable = true
  const refusedTurn: AgentJournalRenderItem = {
    ...reason('refused', 'claude'),
    turnScope: { kind: 'turn', turnItemId: 'turn' }
  }
  const asked = row('asked', {
    kind: 'message',
    role: 'user',
    origin: 'restart-continuation',
    blocks: [{ type: 'text', text: 'Do that request now.' }]
  })
  const items = [person('first'), refusedTurn, asked]
  expect(read(items).refused).toMatchObject({ goingOn: true, run: { phase: 'running' } })
  const note = row('note', { kind: 'status', text: AGENT_SESSION_UPDATE_CONTINUATION_NOTE })
  expect(read([...items, note]).refused).toBeNull()
  // A person's own message is waited on at once.
  expect(read([person('first'), refusedTurn, person('mine')]).refused).toBeNull()
})

// Else "Send again" stands right above "Waiting for Claude…", as if the message already went.
it('offers Send again only once the agent stops working', () => {
  host.capable = true
  const sendAgain = (work: { backgroundWork?: boolean; isWorking?: boolean }) =>
    read([person(UNSENT)], [unsent('claude')], work).refused?.sendAgain
  expect(sendAgain({ backgroundWork: true })).toBeNull()
  expect(sendAgain({ isWorking: true })).toBeNull()
  expect(sendAgain({})).toMatchObject({ onPress: expect.any(Function) })
})
