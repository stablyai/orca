// Shared helpers for the automation-delete tests: real host restart, launch receipts and guards.
import { expect, vi } from 'vitest'
import {
  AUTOMATION_AGENT_CALLER,
  automationRunOperationId
} from '../../../automations/launch/automation-run-operation'
import {
  continueStructuredAgentSessionsAtLaunch,
  structuredAgentSessionLaunchContinuationDeps
} from '../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { rpcCallerOperationKey } from '../../rpc/callers/rpc-caller-identity'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

export async function continueAtTestClock(current: QueuedMessageTestRig) {
  const deps = structuredAgentSessionLaunchContinuationDeps(current.host, () => true)
  if (!deps) {
    throw new Error('expected a structured agent-session host')
  }
  return await continueStructuredAgentSessionsAtLaunch({
    ...deps,
    startedAt: NOW,
    previousRunStartedAt: async () => NOW - 1_000
  })
}

export async function attachTestChat(
  current: QueuedMessageTestRig,
  sessionId: string,
  threadId: string
): Promise<void> {
  expect(
    await current.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: { kind: 'codex', threadId },
        location: HOST_TEST_LOCATION
      })
    )
  ).toMatchObject({ ok: true })
  await current.store.setSessionTabVisibility(sessionId, true)
}

export async function seedChatLaunchReceipt(
  current: QueuedMessageTestRig,
  run: { id: string; createdAt: number },
  sessionId: string,
  messageId: string
): Promise<void> {
  await current.host.deps.store.commitOperationReceipt(
    current.host.deps.store.operationOutcomeReceipt({
      callerKey: rpcCallerOperationKey(AUTOMATION_AGENT_CALLER),
      operationId: automationRunOperationId(run, 'fresh-launch'),
      fingerprint: 'launch-receipt',
      now: NOW,
      outcome: {
        status: 'succeeded',
        sessionId,
        launch: {
          outcome: { kind: 'structured', sessionId, handle: `handle-${sessionId}` },
          worktreeId: HOST_TEST_LOCATION.workspaceId,
          receipt: {
            mode: 'structured',
            preferred: 'structured',
            reason: 'user_default',
            detail: 'structured chat'
          },
          prompt: { delivery: 'submit', outcome: 'journaled', messageId }
        }
      }
    })
  )
}

export function captureWithdrawRead(current: QueuedMessageTestRig): () => Promise<void> {
  const store = current.host.deps.store
  let read: ReturnType<typeof store.cardsQueuedByAutomation> | undefined
  const original = store.cardsQueuedByAutomation.bind(store)
  const spy = vi.spyOn(store, 'cardsQueuedByAutomation').mockImplementation((prompts) => {
    const pending = original(prompts)
    read ??= pending
    return pending
  })
  return async () => {
    await eventually(() => expect(read).toBeDefined())
    await read!
    await Promise.resolve()
    spy.mockRestore()
  }
}
