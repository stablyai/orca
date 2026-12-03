import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { readTestHostJournal } from '../../../../../native-chat/agent-session-journal/journal-observation.test-support'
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
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  harness.cleanup()
  vi.restoreAllMocks()
})

it('keeps one passive sender row per accepted question or handoff across replay and restart', async () => {
  const chat = (rig = await createQueuedMessageTestRig())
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
  const { db, ctx, runtime } = harness.setup(false)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  const from = `orca_session_id:${HOST_TEST_SESSION}`
  const to = `orca_session_id:${recipient}`
  const recordMutationReceipt = vi.fn()
  const caller = {
    ...ctx,
    recordMutationReceipt,
    orchestrationCaller: {
      address: from,
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: HOST_TEST_SESSION,
      sessionId: HOST_TEST_SESSION,
      workspaceId: 'workspace-1'
    }
  }
  const question = {
    from,
    to,
    subject: 'Review the parser',
    body: 'Please review my changes.',
    type: 'question'
  }

  const receipt = await harness.call('orchestration.send', question, caller)
  expect(receipt).toMatchObject({ message: { from_handle: from, to_handle: to } })
  const { message } = receipt as { message: { id: string } }
  expect(db.getMessageById(message.id)?.subject).toBe('Review the parser')

  const before = await readTestHostJournal(chat.host, HOST_TEST_SESSION)
  expect(before.items).toMatchObject([
    {
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      body: {
        kind: 'status',
        sentSessionRequest: { purpose: 'question', subject: 'Review the parser' }
      }
    }
  ])
  const questionCheckpoint = recordMutationReceipt.mock.lastCall?.[0]
  expect(questionCheckpoint).toBeDefined()

  const journalOffline = vi.spyOn(chat.host, 'appendAgentStart').mockResolvedValueOnce(false)
  const handoff = { ...question, subject: 'Finish the parser', type: 'handoff' }
  const handoffReceipt = await harness.call('orchestration.send', handoff, caller)
  const handoffCheckpoint = recordMutationReceipt.mock.lastCall?.[0]
  expect(handoffCheckpoint).toBeDefined()
  expect((await readTestHostJournal(chat.host, HOST_TEST_SESSION)).items).toHaveLength(1)
  journalOffline.mockRestore()

  await chat.restartHostProcess()
  setStructuredAgentSessionHost(chat.host)
  for (const [input, checkpoint, original] of [
    [question, questionCheckpoint, receipt],
    [handoff, handoffCheckpoint, handoffReceipt],
    [handoff, handoffCheckpoint, handoffReceipt]
  ] as const) {
    await expect(
      harness.call('orchestration.send', input, { ...caller, replayedMutationReceipt: checkpoint })
    ).resolves.toMatchObject({ message: (original as { message: object }).message })
  }
  await harness.call(
    'orchestration.send',
    { ...question, subject: 'Parser status', type: 'status' },
    caller
  )

  const after = await readTestHostJournal(chat.host, HOST_TEST_SESSION)
  expect(after.items).toHaveLength(2)
  expect(after.items[0]?.itemId).toBe(before.items[0]?.itemId)
  expect(after.submissions).toHaveLength(0)
  expect(projectStructuredAgentSessionMessages(after.items, [], after.submissions)).toMatchObject([
    {
      role: 'system',
      blocks: [
        {
          text: expect.stringMatching(/^Asked .+ · Review the parser$/),
          sentSessionRequest: { purpose: 'question', subject: 'Review the parser' }
        }
      ]
    },
    {
      role: 'system',
      blocks: [
        {
          text: expect.stringMatching(/^Handed to .+ · Finish the parser$/),
          sentSessionRequest: { purpose: 'handoff', subject: 'Finish the parser' }
        }
      ]
    }
  ])
})
