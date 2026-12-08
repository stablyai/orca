import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'
import {
  createProgramStatusProjector,
  lapsedProgramStatusChildHold
} from '../../../../../../shared/program-status/agent-status-projector'
import type { ParsedAgentStatusPayload } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS } from '../../../program-status/hook-precedence'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const START = Date.parse('2026-01-01T00:00:00Z')
const MINUTE = 60_000
const child = { id: 'run-1', state: 'working', startedAt: START }
let server: AgentHookServer

async function post(payload: Record<string, unknown>) {
  const body = buildBody({ session_id: 'pi-1', ...payload })
  expect((await postHookEvent(server, body, '/hook/pi')).status).toBe(204)
}

function ingestProgramRow(
  payload: ParsedAgentStatusPayload | null | undefined,
  provenance?: { lapsesProgramStatusChildHold: true }
): ParsedAgentStatusPayload {
  if (!payload) {
    throw new Error('expected a program status row')
  }
  server.ingestTerminalStatus({
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    fromProgramStatus: true,
    payload,
    ...provenance
  })
  return payload
}

async function startHeldPiTurn() {
  await post({ hook_event_name: 'before_agent_start', prompt: 'build it' })
  await post({ hook_event_name: 'agent_start', subagents: [child] })
  const projector = createProgramStatusProjector()
  projector.process(`\x1b]7501;state=working:app=pi\x1b\\${childReport('working')}`)
  const held = ingestProgramRow(
    projector.process(`\x1b]7501;state=done:app=pi\x1b\\`).payloads[0]?.payload
  )
  expect(held).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })
  return { projector, held }
}

function childReport(state: 'working' | 'done') {
  return `\x1b]7501;state=${state}:id=subagents/run1:app=pi-subagents\x1b\\`
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
})

// Pi's root goes done while a pi-subagents child it never re-reports runs on; the runtime lapses that hold after 20 min.
it('keeps a quiet Pi lead working with its child after the program child hold lapses', async () => {
  const { held } = await startHeldPiTurn()
  for (const minute of [10, 20]) {
    vi.setSystemTime(START + minute * MINUTE)
    await post({ hook_event_name: 'subagents_update', subagents: [child] })
  }
  vi.setSystemTime(START + 28 * MINUTE)
  ingestProgramRow(lapsedProgramStatusChildHold(held, START, Date.now(), 20 * MINUTE), {
    lapsesProgramStatusChildHold: true
  })
  expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
    state: 'working',
    subagents: [{ id: 'run-1', state: 'working' }]
  })

  await post({ hook_event_name: 'subagents_update', subagents: [] })
  await post({ hook_event_name: 'agent_end' })
  expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'done' })
})

// The program saw its child end, so a hook roster that never dropped the child cannot hold the row past hook silence.
it('settles a Pi row on a program-reported done after the hook silence fallback', async () => {
  const { projector } = await startHeldPiTurn()
  vi.setSystemTime(START + MINUTE)
  await post({ hook_event_name: 'subagents_update', subagents: [child] })
  const done = projector.process(childReport('done')).payloads[0]?.payload
  expect(done).toMatchObject({ state: 'done' })
  ingestProgramRow(done)
  expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'working' })

  vi.setSystemTime(START + MINUTE + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS + 1)
  ingestProgramRow(done)
  expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'done' })
})
