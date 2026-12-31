import { expect, it, vi } from 'vitest'
import { COORDINATOR_PANE_KEY, createOrchestrationRpcHarness } from '../rpc-test-harness'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

const observation = { state: { kind: 'waiting' } }
const point = async () => ({ kind: 'mail-observation', observation })
vi.mock(
  '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (original) => ({
    ...(await original<object>()),
    getStructuredAgentSessionHost: () => ({ deps: { journalDatabase: { readers: { point } } } })
  })
)

const PANES: Record<string, string> = {
  term_coord: COORDINATOR_PANE_KEY,
  term_worker: 'tab_w:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  term_third: 'tab_t:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
}

it('reports only what stored facts prove, and only to the sender or recipient', async () => {
  const { setup, call, cleanup } = createOrchestrationRpcHarness()
  const { db, runtime, ctx, activeRunId: runId } = setup()
  vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
    (handle) => PANES[handle] ?? null
  )
  const find = async (id: string, from?: string, asked = ctx) =>
    await call('orchestration.inbox', { id, from }, asked)
  const look = async (id: string) => {
    const found = await find(id, 'term_worker')
    return Object(found).messages[0]
  }
  const states = (seen: string, working: string, done: string) => ({
    seen: { state: seen },
    working: { state: working },
    done: { state: done }
  })
  const mail = (from: string, to: string, replyTo?: string) =>
    db.messages.insertMessage({ from, to, subject: 's', runId, replyTo, threadId: replyTo }).id

  const pulled = mail('term_worker', `run:${runId}`)
  expect(await look(pulled)).toMatchObject(states('no', 'no', 'no'))
  const third = { ...ctx, orchestrationCompatibilityEvidence: { paneKey: PANES.term_third } }
  const attest = vi.spyOn(runtime.parts.orchestration, 'verifyOrchestrationCompatibilityCaller')
  const plain = await find(pulled)
  expect(plain).toMatchObject({ messages: [{ id: pulled }], count: 1 })
  expect(JSON.stringify(plain)).not.toMatch(/"(seen|working|done)"/)
  expect(await find(pulled, 'term_third')).toEqual(plain)
  attest.mockReturnValueOnce(null)
  expect(await find(pulled, 'term_worker', third)).toEqual(plain)
  attest.mockImplementationOnce(() => {
    throw new OrchestrationError('consumer_fenced', 'fenced')
  })
  expect(await find(pulled, 'term_worker', third)).toEqual(plain)
  expect(await find('msg_none', 'term_third')).toEqual({ messages: [], count: 0 })
  await call('orchestration.check', { terminal: 'term_coord', run: runId }, ctx)
  expect(await look(pulled)).toMatchObject(states('yes', 'unknown', 'no'))
  db.db.exec(`UPDATE runs SET updated_at = '2026-01-01 00:00:00'`)
  db.db.exec(`UPDATE deliveries SET acknowledged_at = '2026-01-01 00:01:00'`)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1, 0, 2) })
  const status = vi.spyOn(runtime.parts.agents, 'readAgentStatusOfPanes')
  const row = { paneKey: COORDINATOR_PANE_KEY, connectionId: null, prompt: '', stateStartedAt: 1 }
  status.mockReturnValue([{ ...row, state: 'working', receivedAt: Date.UTC(2026, 0, 1, 0, 0) }])
  expect(await look(pulled)).toMatchObject(states('yes', 'unknown', 'no'))
  status.mockReturnValue([{ ...row, state: 'working', receivedAt: Date.UTC(2026, 0, 1, 0, 2) }])
  expect(await look(pulled)).toMatchObject(states('yes', 'yes', 'no'))
  vi.useRealTimers()
  const offered = mail('term_worker', 'term_other')
  db.db.prepare(`UPDATE messages SET whole_offer_operation_id = 'op' WHERE id = ?`).run(offered)
  expect(await look(offered)).toMatchObject(states('unknown', 'unknown', 'no'))
  const card = { mailbox_handle: 'term_other', message_id: offered, session_id: 's' }
  db.structuredMailSends.reserveStructuredMailSend({
    ...card,
    operation_id: 'pointer',
    minted_at_ms: 1
  })
  expect(await look(offered)).toMatchObject(states('unknown', 'unknown', 'no'))
  const remote = mail('term_worker', `run:${runId}`)
  const asked = `remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id)`
  db.db.prepare(`INSERT INTO ${asked} VALUES (?, 'c', ?, 'e', 'd')`).run(remote, runId ?? null)
  expect(await look(remote)).toMatchObject(states('unknown', 'unknown', 'unknown'))
  const unproven = mail('term_worker', 'term_other')
  db.inbox.markAsReadAndDelivered([unproven], { kind: 'orca' })
  expect(await look(unproven)).toMatchObject(states('unknown', 'unknown', 'no'))
  mail('term_third', 'term_worker', unproven)
  expect(await look(unproven)).toMatchObject(states('unknown', 'unknown', 'unknown'))
  mail('term_other', 'term_worker', unproven)
  expect(await look(unproven)).toMatchObject(states('yes', 'unknown', 'yes'))
  cleanup()
})
