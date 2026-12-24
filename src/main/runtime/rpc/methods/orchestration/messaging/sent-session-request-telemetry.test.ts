import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import {
  CHAT_SENT_REQUEST_RECORDED_RESULTS,
  chatSentRequestRecordedSchema
} from '../../../../../../shared/telemetry/schemas/telemetry-end-all-sent-request-event-schemas'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import * as telemetryClient from '../../../../../telemetry/client'
import { telemetryEventSampleRate } from '../../../../../telemetry/event-sampling'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  harness.cleanup()
  vi.restoreAllMocks()
})

async function setupChats() {
  const chat = (rig = await createQueuedMessageTestRig({ supportsTurnInterrupt: false }))
  const recipient = 'session-beta'
  await expect(
    chat.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: recipient,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
      })
    )
  ).resolves.toMatchObject({ ok: true })
  setStructuredAgentSessionHost(chat.host)
  const { db, runtime } = harness.setup(false)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  const from = `orca_session_id:${HOST_TEST_SESSION}`
  const to = `orca_session_id:${recipient}`
  const send = (requestId: string, params: Record<string, unknown>) =>
    dispatcher.dispatch({
      id: requestId,
      authToken: 'test-token',
      method: 'orchestration.send',
      params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: requestId,
      orchestrationCompatibilityEvidence: { agentSessionId: HOST_TEST_SESSION }
    })
  const recorded: { kind: string; result: string }[] = []
  vi.spyOn(telemetryClient, 'track').mockImplementation((name, props) => {
    if (name === 'chat_sent_request_recorded') {
      const parsed = chatSentRequestRecordedSchema.parse(props)
      recorded.push(parsed)
    }
    return true
  })
  return { chat, db, runtime, from, to, send, recorded }
}

describe('chat_sent_request_recorded telemetry', () => {
  it('records written, write_failed, chat_cleared, and emits nothing on replay or ineligible sends', async () => {
    const { chat, from, to, send, recorded } = await setupChats()
    const base = { from, to, subject: 'Check this', body: 'Details' }

    // 1. Written question.
    await expect(send('q-ok', { ...base, type: 'question' })).resolves.toMatchObject({ ok: true })

    // 2. Failed write on first attempt -> write_failed; replay writes the row and emits nothing.
    const failOnce = vi
      .spyOn(chat.host, 'appendAgentStart')
      .mockRejectedValueOnce(new Error('disk full'))
    await expect(send('h-retry', { ...base, type: 'handoff' })).resolves.toMatchObject({ ok: true })
    failOnce.mockRestore()
    await expect(send('h-retry', { ...base, type: 'handoff' })).resolves.toMatchObject({
      ok: true,
      result: { mutation: { requestId: 'h-retry', replayed: true } }
    })

    // 3. Chat cleared between capture and write -> chat_cleared.
    const cleared = vi.spyOn(chat.host, 'appendAgentStart').mockResolvedValueOnce(false)
    await expect(send('q-cleared', { ...base, type: 'question' })).resolves.toMatchObject({
      ok: true
    })
    cleared.mockRestore()

    // 4. Status mail is ineligible and emits nothing.
    await expect(send('s-ignored', { ...base, type: 'status' })).resolves.toMatchObject({
      ok: true
    })

    expect(recorded).toEqual([
      { kind: 'question', result: 'written' },
      { kind: 'handoff', result: 'write_failed' },
      { kind: 'question', result: 'chat_cleared' }
    ])
  })

  it('records recipient_unreadable and chat_host_not_ready, and stays silent when capture fails', async () => {
    const { chat, db, runtime, from, to, send, recorded } = await setupChats()
    const base = { from, to, subject: 'Check this', body: 'Details', type: 'question' }

    // Capture failing twice emits nothing on accepted or refused sends.
    const readFail = vi
      .spyOn(chat.host, 'captureAgentStartDestination')
      .mockRejectedValueOnce(new Error('db busy'))
      .mockRejectedValueOnce(new Error('db busy'))
    await expect(send('q-read-fail', base)).resolves.toMatchObject({ ok: true })
    const run = db.createRun({
      objective: 'Refused send check',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: parseOrcaSessionAddress(from)
    })
    const task = db.createTask({ runId: run.id, spec: 'Check' })
    const dispatch = createRootDispatch(db, task.id, to)
    readFail
      .mockImplementationOnce(async () => {
        db.completeDispatch(dispatch.id)
        throw new Error('db busy')
      })
      .mockRejectedValueOnce(new Error('db busy'))
    await expect(
      send('q-read-fail-refused', { ...base, to: `dispatch:${dispatch.id}` })
    ).resolves.toMatchObject({ ok: false, error: { code: 'dispatch_inactive' } })
    readFail.mockRestore()
    expect(recorded).toEqual([])

    // Recipient name unreadable when preparing card -> recipient_unreadable.
    const unreadName = vi
      .spyOn(runtime.orchestrationSenderNames, 'sender')
      .mockImplementationOnce(() => {
        throw new Error('corrupt metadata')
      })
    await expect(send('q-recipient-unreadable', base)).resolves.toMatchObject({ ok: true })
    unreadName.mockRestore()

    // Host disappears after message commit and before write -> chat_host_not_ready.
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementationOnce(() => {
      setStructuredAgentSessionHost(null)
    })
    await expect(send('q-host-gone', base)).resolves.toMatchObject({ ok: true })

    expect(recorded).toEqual([
      { kind: 'question', result: 'recipient_unreadable' },
      { kind: 'question', result: 'chat_host_not_ready' }
    ])
  })

  it('samples chat_sent_request_recorded at 10% for every result and leaves terminal_end_all_finished unsampled', () => {
    const fixedNow = 1_700_000_000_000
    for (const result of CHAT_SENT_REQUEST_RECORDED_RESULTS) {
      expect(
        telemetryEventSampleRate(
          'chat_sent_request_recorded',
          { kind: 'question', result },
          fixedNow,
          () => undefined
        )
      ).toBe(0.1)
    }
    expect(
      telemetryEventSampleRate(
        'terminal_end_all_finished',
        { result: 'all_ended', asked_first: false },
        fixedNow,
        () => undefined
      )
    ).toBe(1)
  })
})
