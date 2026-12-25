import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'

const INITIAL_PANES: Record<string, string> = {
  term_a: 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  term_b: 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  term_worker: 'tab_c:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  term_outsider: 'tab_e:eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  structworker_a: 'tab_d:dddddddd-dddd-4ddd-8ddd-dddddddddddd'
}

describe('mail to a live former coordinator terminal after another terminal takes over its Run', () => {
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let dispatcher: RpcDispatcher
  let livePanes: Map<string, string>
  let requests = 0
  let runId = ''

  const call = (method: string, params: Record<string, unknown>) => {
    requests += 1
    return dispatcher.dispatch({
      id: `req_${requests}`,
      authToken: 'local',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: `orch_${requests}`,
      method,
      params
    })
  }

  const check = (terminal: string) => call('orchestration.check', { terminal })

  beforeEach(async () => {
    db = new OrchestrationDb(':memory:')
    livePanes = new Map(Object.entries(INITIAL_PANES))
    runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation((h) => livePanes.get(h) ?? null)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((h) => livePanes.get(h) ?? null)
    runtime.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })

    const created = await call('orchestration.runCreate', {
      objective: 'Takeover test',
      from: 'term_a'
    })
    expect(created).toMatchObject({ ok: true })
    runId = db.listRuns().runs.find((run) => run.legacy === 0)?.id ?? ''
    expect(runId).not.toBe('')

    const takenOver = await call('orchestration.runUse', { id: runId, from: 'term_b' })
    expect(takenOver).toMatchObject({ ok: true })
  })

  afterEach(() => {
    db.close()
    vi.restoreAllMocks()
  })

  it.each([
    ['the current coordinator', 'term_b', false],
    ['the current coordinator naming the Run', 'term_b', true],
    ['a terminal outside the Run', 'term_outsider', false]
  ])('reaches the live former coordinator terminal when %s sends to it', async (_, from, named) => {
    const sent = await call('orchestration.send', {
      from,
      to: 'term_a',
      ...(named ? { run: runId } : {}),
      type: 'status',
      subject: 'Decision',
      body: 'Proceed'
    })

    expect(sent).toMatchObject({
      ok: true,
      result: {
        message: { to_handle: 'term_a' },
        warnings: [expect.objectContaining({ code: 'legacy_terminal_recipient' })]
      }
    })
    expect(await check('term_a')).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ subject: 'Decision' })] }
    })
    expect(await check('term_b')).toMatchObject({
      ok: true,
      result: { count: 0, messages: [] }
    })
  })

  it('reaches the live former coordinator terminal when the current coordinator replies to it', async () => {
    const incoming = db.insertMessage({
      from: 'term_a',
      to: `run:${runId}`,
      subject: 'Question',
      body: 'Which option?',
      runId
    })
    const replied = await call('orchestration.reply', {
      id: incoming.id,
      from: 'term_b',
      body: 'Option A'
    })

    expect(replied).toMatchObject({
      ok: true,
      result: { message: { to_handle: 'term_a' } }
    })
    expect(await check('term_a')).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ body: 'Option A' })] }
    })
    expect(await check('term_b')).toMatchObject({
      ok: true,
      result: { count: 0, messages: [] }
    })
  })

  it('keeps following the Run when an active worker in that Run sends to the former coordinator', async () => {
    const task = db.createTask({ runId, spec: 'Worker check' })
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      assigneePaneKey: INITIAL_PANES.term_worker,
      creator: { kind: 'terminal', handle: 'term_b' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })

    const sent = await call('orchestration.send', {
      from: 'term_worker',
      to: 'term_a',
      type: 'escalation',
      subject: 'Worker update',
      body: 'Still working'
    })

    expect(sent).toMatchObject({
      ok: true,
      result: { message: { to_handle: `run:${runId}` } }
    })
    expect(await check('term_b')).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ subject: 'Worker update' })] }
    })
  })

  it('keeps following the Run once the former coordinator terminal is closed', async () => {
    livePanes.delete('term_a')

    const sent = await call('orchestration.send', {
      from: 'term_b',
      to: 'term_a',
      type: 'status',
      subject: 'After close',
      body: 'Archive'
    })

    expect(sent).toMatchObject({
      ok: true,
      result: { message: { to_handle: `run:${runId}` } }
    })
  })

  it('keeps following the Run for a structured worker handle even when the coordinator sends to it', async () => {
    db.rememberRunCoordinatorHandle(runId, 'structworker_a')

    const sent = await call('orchestration.send', {
      from: 'term_b',
      to: 'structworker_a',
      type: 'status',
      subject: 'Structured worker',
      body: 'Stay on Run'
    })

    expect(sent).toMatchObject({
      ok: true,
      result: { message: { to_handle: `run:${runId}` } }
    })
  })
})
