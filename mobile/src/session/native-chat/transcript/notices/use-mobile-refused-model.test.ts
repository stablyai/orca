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
import { useMobileRefusedModel } from './use-mobile-refused-model'

const host = vi.hoisted(() => ({ capable: true }))
vi.mock('../../../../worktree/execution-hosts/use-route-capability', () => ({
  useOptionalRouteCapability: () => host.capable
}))
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { addEventListener: vi.fn() }
}))
vi.mock('../../input/session-options/use-mobile-model-cli-update', () => ({
  useOwnModelCli: () => ({ cli: null, runKey: '', client: null, online: false }),
  useModelCliAnswer: () => ({ answer: undefined, refused: false, confirmed: false })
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

function read(items: AgentJournalRenderItem[], submissions: AgentJournalSubmission[] = []): View {
  let view: View | undefined
  const journal = { items, submissions }
  function Harness() {
    view = useMobileRefusedModel({
      journal,
      settledTurns: null,
      sessionId: 'chat',
      modelCli: null,
      backgroundWork: false
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
  return view!
}

const UNSENT = agentJournalSubmissionKey('unsent')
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

    const waiting = read(
      [person(UNSENT), reason(REASON, agent)],
      [
        {
          clientMessageId: 'unsent',
          fence: 1,
          payloadFingerprint: 'f',
          providerItemId: null,
          submittedAt: 1,
          resolvedAt: 1,
          dispatchState: 'rejected',
          ...agentSessionFailureWords(tooOld(agent), { surface: 'rejection' })
        }
      ]
    )
    expect([...waiting.hiddenRows]).toEqual(waitingHidden)
    expect(waiting.refused?.rowId).toBe(waitingRow)
  }
)
