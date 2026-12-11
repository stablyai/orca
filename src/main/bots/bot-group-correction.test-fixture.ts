import { expect } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { type setup, WRITER } from './bot-group-routing.test-fixture'

type TestRoom = Awaited<ReturnType<typeof setup>>

export async function startTurn(host: TestRoom, operationId: string) {
  const { send, turnId } = await host.waitForDelivery(operationId)
  const identity = {
    provider: 'codex' as const,
    threadId: HOST_TEST_THREAD,
    turnId,
    ordinal: 0
  }
  expect(
    host.events.get(send.sessionId)!.appendLifecycleBatch!(
      `turn-running:${turnId}`,
      [
        {
          kind: 'item',
          identity,
          body: {
            kind: 'turn',
            turnId,
            userItemId: agentJournalSubmissionKey(send.clientMessageId),
            state: 'running',
            startedAt: HOST_TEST_NOW
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )
  ).toMatchObject({ accepted: true })
  await host.rig.host.flushStreamedEvents(send.sessionId)
  return { send, turnId }
}

export function requestFor(host: TestRoom, owner: BotGroupMessage, sessionId = WRITER) {
  const sessionProof = host.rig.host.deps.store.getRecord(sessionId)?.lease.ownerProcess?.spawnToken
  expect(sessionProof).toBeTruthy()
  return { sessionId, sessionProof, ownerMessageId: owner.id }
}

export function correct(host: TestRoom, owner: BotGroupMessage, sessionId = WRITER) {
  return host.call('correct', requestFor(host, owner, sessionId), { caller: LOCAL_CLI_RPC_CALLER })
}
