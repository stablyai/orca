import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import {
  peerCoordinatorAddress,
  peerCoordinatorCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { settleActiveDispatchesForTask } from '../../../../orchestration/db/dispatch-context/dispatch-completion'
import { SendParams } from './send-params'
import { resolveBareOrchestrationRecipient } from './recipient-routing'
import { ReplyParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'

const INITIAL_PANES: Record<string, string> = {
  term_a: 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  term_b: 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  term_worker: 'tab_c:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  structworker_a: 'tab_d:dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  term_x: 'tab_e:eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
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

  it('reaches the live former coordinator terminal when the current coordinator sends to it', async () => {
    const sent = await call('orchestration.send', {
      from: 'term_b',
      to: 'term_a',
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

  it('reaches the live former coordinator terminal when the current coordinator replies without --from', async () => {
    const incoming = db.insertMessage({
      from: 'term_a',
      to: 'term_b',
      subject: 'Direct question',
      body: 'Which option?',
      runId,
      // Read before takeover so the trigger keeps to_handle on term_b instead of rewriting to run:<id>.
      handled: true
    })
    expect(db.getMessageById(incoming.id)?.to_handle).toBe('term_b')
    const replied = await call('orchestration.reply', {
      id: incoming.id,
      body: 'Option B'
    })

    expect(replied).toMatchObject({
      ok: true,
      result: { message: { to_handle: 'term_a' } }
    })
    expect(await check('term_a')).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ body: 'Option B' })] }
    })
    expect(await check('term_b')).toMatchObject({
      ok: true,
      result: { count: 0, messages: [] }
    })
  })

  it('refuses a paired Orca send to a live terminal that also formerly coordinated another Run', async () => {
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'peer_fp_1',
      peerRun: {
        conversationId: 'peerconv_1',
        runId: 'home_run_1',
        label: 'Home Orca'
      }
    })
    const task = db.createTask({ runId: peerRun.run_id, spec: 'Settled peer task' })
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_x',
      assigneePaneKey: INITIAL_PANES.term_x,
      creator: { kind: 'terminal', handle: peerCoordinatorAddress(peerRun.conversation_id) },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    settleActiveDispatchesForTask(db, task.id, 'completed')
    db.rememberRunCoordinatorHandle(runId, 'term_x')

    const sendMethod = ORCHESTRATION_METHODS.find((m) => m.name === 'orchestration.send')!
    const rawCtx = {
      runtime,
      orchestrationCaller: peerCoordinatorCaller(peerRun),
      revalidateLegacyCoordinator: () => {},
      recordMutationReceipt: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.send reads only these stubbed RPC context fields for peer callers.
    const peerCtx = rawCtx as unknown as Parameters<typeof sendMethod.handler>[1]

    await expect(
      sendMethod.handler(
        SendParams.parse({
          from: peerCoordinatorAddress(peerRun.conversation_id),
          to: 'term_x',
          type: 'status',
          subject: 'Peer probe',
          body: 'Should be refused',
          run: peerRun.run_id
        }),
        peerCtx
      )
    ).rejects.toMatchObject({ code: 'recipient_run_mismatch' })
    await expect(
      sendMethod.handler(
        SendParams.parse({
          from: peerCoordinatorAddress(peerRun.conversation_id),
          to: 'term_x',
          type: 'status',
          subject: 'Peer probe',
          body: 'Should be refused'
        }),
        peerCtx
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(db.getAllMessagesForHandle('term_x')).toEqual([])
  })

  it('refuses a paired Orca reply to a live terminal that formerly coordinated another Run', async () => {
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'peer_fp_2',
      peerRun: {
        conversationId: 'peerconv_2',
        runId: 'home_run_2',
        label: 'Home Orca'
      }
    })
    db.rememberRunCoordinatorHandle(runId, 'term_x')
    const peerAddr = peerCoordinatorAddress(peerRun.conversation_id)
    const incoming = db.insertMessage({
      from: 'term_x',
      to: peerAddr,
      subject: 'Peer question',
      body: 'Reply test',
      runId: peerRun.run_id
    })

    const replyMethod = ORCHESTRATION_METHODS.find((m) => m.name === 'orchestration.reply')!
    const rawCtx = {
      runtime,
      orchestrationCaller: peerCoordinatorCaller(peerRun),
      revalidateLegacyCoordinator: () => {},
      recordMutationReceipt: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.reply reads only these stubbed RPC context fields for peer callers.
    const peerCtx = rawCtx as unknown as Parameters<typeof replyMethod.handler>[1]

    await expect(
      replyMethod.handler(
        ReplyParams.parse({ id: incoming.id, body: 'Should be refused' }),
        peerCtx
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(db.getAllMessagesForHandle('term_x')).toEqual([])
    expect(db.getMessageById(incoming.id)?.read).toBe(0)
  })

  it('refuses a local send with a mismatched explicit Run to a live terminal formerly coordinating another Run', async () => {
    db.rememberRunCoordinatorHandle(runId, 'term_x')
    const otherRun = db.createRun({
      objective: 'Other run',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const sent = await call('orchestration.send', {
      from: 'term_b',
      to: 'term_x',
      run: otherRun.id,
      type: 'status',
      subject: 'Wrong run',
      body: 'Should be refused'
    })

    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'recipient_run_mismatch' }
    })
    expect(db.getAllMessagesForHandle('term_x')).toEqual([])
  })

  it('refuses a paired Orca send to a dispatch whose assignee now coordinates another local Run', async () => {
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'peer_fp_3',
      peerRun: {
        conversationId: 'peerconv_3',
        runId: 'home_run_3',
        label: 'Home Orca'
      }
    })
    const task = db.createTask({ runId: peerRun.run_id, spec: 'Active peer task' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_x',
      assigneePaneKey: INITIAL_PANES.term_x,
      creator: { kind: 'terminal', handle: peerCoordinatorAddress(peerRun.conversation_id) },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const localRun = db.createRun({
      objective: 'Local R2',
      coordinatorHandle: 'term_x',
      coordinatorPaneKey: INITIAL_PANES.term_x
    })

    const sendMethod = ORCHESTRATION_METHODS.find((m) => m.name === 'orchestration.send')!
    const rawCtx = {
      runtime,
      orchestrationCaller: peerCoordinatorCaller(peerRun),
      revalidateLegacyCoordinator: () => {},
      recordMutationReceipt: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.send reads only these stubbed RPC context fields for peer callers.
    const peerCtx = rawCtx as unknown as Parameters<typeof sendMethod.handler>[1]

    await expect(
      sendMethod.handler(
        SendParams.parse({
          from: peerCoordinatorAddress(peerRun.conversation_id),
          to: `dispatch:${dispatch.id}`,
          type: 'status',
          subject: 'Redirect probe',
          body: 'Should be refused'
        }),
        peerCtx
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(db.getAllMessagesForHandle(`run:${localRun.id}`)).toEqual([])
  })

  it('keeps routing unscoped senders and callers without senderCoordinates to the former Run', async () => {
    const sent = await call('orchestration.send', {
      from: 'term_x',
      to: 'term_a',
      type: 'status',
      subject: 'Outside mail',
      body: 'For current coordinator'
    })

    expect(sent).toMatchObject({
      ok: true,
      result: { message: { to_handle: `run:${runId}` } }
    })
    expect(await check('term_b')).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ subject: 'Outside mail' })] }
    })
    expect(await check('term_a')).toMatchObject({
      ok: true,
      result: { count: 0, messages: [] }
    })
    expect(resolveBareOrchestrationRecipient({ runtime, db, handle: 'term_a' })).toEqual({
      ok: true,
      to: `run:${runId}`,
      runId
    })
  })

  it('reaches the live former coordinator terminal when the attested coordinator replies to run: mail without --from', async () => {
    const incoming = db.insertMessage({
      from: 'term_a',
      to: `run:${runId}`,
      subject: 'Run question',
      body: 'Need answer',
      runId
    })
    vi.spyOn(runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
      hostScope: { kind: 'local', hostId: 'local' },
      paneKey: INITIAL_PANES.term_b,
      terminalHandle: 'term_b',
      processIncarnation: 'inc_b',
      launchTokenHash: 'a'.repeat(64)
    })
    const replied = await dispatcher.dispatch({
      id: `req_${++requests}`,
      authToken: 'local',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: `orch_${requests}`,
      orchestrationCompatibilityEvidence: {
        terminalHandle: 'term_b',
        paneKey: INITIAL_PANES.term_b,
        launchToken: 'tok_b'
      },
      method: 'orchestration.reply',
      params: { id: incoming.id, body: 'Option C' }
    })

    expect(replied).toMatchObject({
      ok: true,
      result: { message: { to_handle: 'term_a' } }
    })
    expect(await check('term_a')).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ body: 'Option C' })] }
    })
    expect(await check('term_b')).toMatchObject({
      ok: true,
      result: { count: 0, messages: [] }
    })
  })

  it('keeps Run-owned delivery when replying with an explicit run', async () => {
    const incoming = db.insertMessage({
      from: 'term_a',
      to: `run:${runId}`,
      subject: 'Threaded run question',
      body: 'Keep on run',
      runId
    })
    const replied = await call('orchestration.reply', {
      id: incoming.id,
      from: 'term_b',
      run: runId,
      body: 'Run-owned answer'
    })

    expect(replied).toMatchObject({
      ok: true,
      result: { message: { to_handle: `run:${runId}`, run_id: runId } }
    })
    expect(await check('term_a')).toMatchObject({
      ok: true,
      result: { count: 0, messages: [] }
    })
    expect(await check('term_b')).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ body: 'Run-owned answer' })] }
    })
  })
})
