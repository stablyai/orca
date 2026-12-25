import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  type OrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { createCrewRecipientInputs } from '../../../../orchestration/crew/crew-recipient-inputs'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { retireCoordinatorChatRuns } from '../../../../orchestration/db/runs/retired-coordinator-runs'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { resolveBareOrchestrationRecipient } from './recipient-routing'

const CLOSED = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const OPEN = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const ALSO_CLOSED = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  const records = new Map<string, ReturnType<typeof botChat>['record']>(
    [CLOSED, OPEN, ALSO_CLOSED].map((id) => [id, botChat('Docs', id).record])
  )
  const store = {
    getConversation: (id: string) => records.get(id) ?? null,
    listConversations: () => [...records.values()],
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [OPEN] }),
    isSessionTabRetired: (id: string) => id !== OPEN
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recipient routing reads only the host's record store.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
})

function runOf(chat: OrcaSessionId): string {
  return db.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: chat
  }).id
}

function handOver(runId: string, to: { chat: OrcaSessionId } | { pane: string }): void {
  db.bindRun({
    runId,
    coordinatorHandle: 'pane' in to ? 'term_next' : null,
    coordinatorPaneKey: 'pane' in to ? to.pane : null,
    coordinatorOrcaSessionId: 'chat' in to ? to.chat : null
  })
}

/** Where mail to the chat goes; the crew list must offer it exactly when a send would take it. */
function route(chat: OrcaSessionId, senderRunId?: string): string {
  const sent = resolveBareOrchestrationRecipient({
    runtime: new OrcaRuntimeService(null),
    db,
    handle: `orca_session_id:${chat}`,
    senderRunId
  })
  const crew = createCrewRecipientInputs(
    db,
    readAgentSessionRecordStore(),
    (id) => id,
    () => null
  )
  crew.prepare([chat])
  const offered = crew.finish([chat], senderRunId, { livePane: () => null, process: () => null })
  expect(offered(chat)).toBe(sent.ok)
  return sent.ok ? sent.to : sent.code
}

it('refuses mail to a closed chat unless the Run it is about still has a reader', () => {
  const run = runOf(CLOSED)
  expect(route(CLOSED, run)).toBe('session_caller_not_live')

  retireCoordinatorChatRuns(db, CLOSED)
  expect(route(CLOSED, run)).toBe('session_caller_not_live')

  handOver(run, { chat: ALSO_CLOSED })
  expect(route(CLOSED, run)).toBe('session_caller_not_live')

  handOver(run, { chat: OPEN })
  expect(route(CLOSED, run)).toBe(`run:${run}`)

  handOver(run, { pane: 'tab-1:pane-1' })
  expect(route(CLOSED, run)).toBe(`run:${run}`)

  const unread = runOf(CLOSED)
  retireCoordinatorChatRuns(db, CLOSED)
  expect(route(CLOSED, run)).toBe(`run:${run}`)
  expect(route(CLOSED, unread)).toBe('session_caller_not_live')
  expect(route(CLOSED)).toBe('session_caller_not_live')
})

it('keeps mail to an open chat in the Run it leads', () => {
  const run = runOf(OPEN)
  expect(route(OPEN)).toBe(`run:${run}`)
})
