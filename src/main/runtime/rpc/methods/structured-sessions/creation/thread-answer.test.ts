import type { AgentSessionOperationRow } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { expect, it } from 'vitest'
import { threadAnswer } from './thread-answer'
import {
  structuredSendAnswer,
  queuedSendAnswer
} from '../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'

// 卡片的最终交接 ID 不同于首发 ID，只有实际接受的正文匹配时才能清稿。
it('follows consumedAs across long queues, withdrawal, edited batches and goal replay', async () => {
  let state = 'queued'
  let fingerprint = 'edited'
  const receipt: AgentSessionOperationRow = {
    callerKey: 'desktop-renderer',
    operationId: 'goal',
    fingerprint: 'body',
    operationTimestamp: 0,
    recordedAt: 0,
    expiresAt: 1,
    outcome: { status: 'unknown' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only keyed reads of an existing queue card and its terminal submission are reachable.
  const journal = {
    queuedMessages: {
      get: async () => ({ state, consumedAs: state === 'dispatched' ? 'batch' : null })
    },
    reads: {
      submission: async (id: string) =>
        id === 'batch' ? { dispatchState: 'accepted', payloadFingerprint: fingerprint } : undefined
    }
  } as unknown as Parameters<typeof structuredSendAnswer>[0]
  const host = {
    queuedSendAnswer: async (_id: string, op: string) => queuedSendAnswer(journal, op),
    sendAnswer: async (id: string, op: string) =>
      structuredSendAnswer(journal, () => ({ verdict: 'absent' }), id, op),
    deps: {
      store: {
        getOperationRow: (caller: string, id: string) =>
          caller === receipt.callerKey && id === receipt.operationId ? receipt : null
      },
      get journalDatabase(): never {
        throw new Error('unexpected direct submission')
      }
    }
  }
  const answer = (op = 'message', body = 'body') =>
    threadAnswer(host, 'thread-id', 'desktop-renderer', op, body)
  for (const kind of ['unknown', 'unreadable'] as const) {
    expect(
      await threadAnswer(
        { ...host, sendAnswer: async () => ({ kind }) },
        'thread-id',
        'desktop-renderer',
        'message',
        'body'
      )
    ).toBe('waiting')
  }
  expect(await answer()).toBe('waiting')
  state = 'withdrawn'
  expect(await answer()).toBe('rejected')
  state = 'dispatched'
  expect(await answer()).toBe('changed')
  fingerprint = 'body'
  expect(await answer()).toBe('accepted')
  expect(await answer('goal', 'goal:body')).toBe('waiting')
  receipt.outcome = { status: 'succeeded', sessionId: 'thread-id' }
  expect(await answer('goal', 'goal:body')).toBe('accepted')
  expect(await answer('other', 'goal:body')).toBe('rejected')
  expect(await answer('goal', 'goal:changed')).toBe('rejected')
})
