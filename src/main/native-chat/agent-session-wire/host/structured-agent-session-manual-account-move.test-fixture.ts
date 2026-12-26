import { captureMoveQueue, movePrompts } from './structured-agent-session-account-move-queue'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { assert, expect, afterEach } from 'vitest'
import { join } from 'node:path'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { withNativeChatCutTurnNotices } from '../../../../shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as id,
  HOST_TEST_THREAD as threadId,
  hostTestOperationId
} from './testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from './testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { AccountMove } from './structured-agent-session-account-move-transition'

export let rig: QueuedMessageTestRig
afterEach(async () => {
  await rig?.dispose()
})
export async function setup(
  options: Pick<
    NonNullable<Parameters<typeof createQueuedMessageTestRig>[0]>,
    'now' | 'usageLimitAutoContinue' | 'beforeAttach' | 'agent'
  > & { selected?: () => string } = {}
) {
  let root = ''
  rig = await createQueuedMessageTestRig({
    ...options,
    beforeAttach: (host, dir) => {
      options.beforeAttach?.(host, dir)
      root = dir
    },
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    wrapAdapter: (adapter) => ({
      ...adapter,
      steeringMode: () => 'queue',
      acquire: async (request) => {
        const acquired = await adapter.acquire(request)
        if (request.identity.agent !== 'codex') {
          return acquired
        }
        const accountId = request.targetAccount?.accountId ?? options.selected?.() ?? 'a'
        const path = join(root, accountId)
        return {
          ...acquired,
          checkNamed: async () => {},
          launchAccount: {
            kind: 'fresh',
            route: 'managed',
            accountId,
            accountHome: { variable: 'CODEX_HOME', path },
            preparedCodexHome: path
          }
        }
      }
    })
  })
  const currentSession = () => rig.host.collaboratorsForTests().sessions.get(id)!
  await eventually(() => expect(currentSession().child?.phase).toBe('ready'))
  return async (): Promise<AccountMove> => {
    const session = currentSession()
    const work = await rig.host.currentWork(id)
    const active = work?.activeTurn()
    const record = rig.store.requireWritableRecord(id)
    return {
      record,
      hasActiveWorkerDispatch: () => false,
      child: session.child ?? undefined,
      queue: await captureMoveQueue(session.journal),
      turn: active
        ? {
            itemId: active.item.itemId,
            ...movePrompts(work!),
            turnId: active.turnId,
            userItemId: readAgentJournalTurn(active.item.body)!.userItemId!
          }
        : undefined,
      facts: {
        executionHostId: record.location.executionHostId,
        provider: 'codex',
        hostCredentials: true,
        selectedId: 'b',
        autoSwitch: false,
        availability: new Map([['b', 'available']])
      },
      accountId: 'b',
      operationId: hostTestOperationId(),
      deadline: Date.now() + 5000,
      signal: new AbortController().signal,
      current: () => true
    }
  }
}
export async function startCodexTurn(work: string) {
  await rig.settleAccepted(work, 'work')
  await rig.journal().appendItem(
    { provider: 'codex', threadId, turnId: 'work', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'work',
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(work),
      state: 'running'
    },
    {
      fence: rig.store.requireWritableRecord(id).lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

export async function busy(waiting = true) {
  const snapshot = await setup()
  await startCodexTurn(await rig.workingSend())
  if (!waiting) {
    return snapshot
  }
  for (const text of ['first', 'second', 'mail']) {
    await enqueue(text)
  }
  return snapshot
}
export async function enqueue(text: string) {
  const fence = rig.store.requireWritableRecord(id).lease.runtimeFence
  const queued = rig.send(
    text,
    'queue-if-active',
    text === 'mail'
      ? {
          internal: true,
          fence,
          from: {
            kind: 'agent',
            senders: [],
            orchestration: {
              message: 'mail-notice',
              mailbox: 'term_b',
              dispatchId: null,
              messages: []
            }
          }
        }
      : { fence }
  )
  expect(await queued.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: queued.id } }
  })
  return queued.id
}

export async function ask(kind: 'approval' | 'question', turnItemId: string) {
  const prompt =
    kind === 'approval'
      ? { kind, title: 'Run command?', detail: null }
      : { kind, question: 'Which branch?' }
  await rig.journal().appendItem(
    { provider: 'codex', threadId, turnId: 'work', ordinal: 2 },
    {
      ...prompt,
      options: [{ id: 'yes', label: 'Yes' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId } }
  )
}

/** Opens the turn a sent message started, then reads the stop lines a window adds to the history. */
export async function stopLinesAfterTurn(clientMessageId?: string) {
  if (clientMessageId) {
    await rig.journal().appendItem(
      { provider: 'codex', threadId, turnId: clientMessageId, ordinal: 0 },
      {
        kind: 'turn',
        turnId: clientMessageId,
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(clientMessageId),
        state: 'running'
      },
      {
        fence: rig.store.requireWritableRecord(id).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  }
  const { result } = await rig.journal().history({ direction: 'tail', limit: 100 })
  assert(result.ok)
  const { items } = result.page
  return withNativeChatCutTurnNotices(items).length - items.length
}
