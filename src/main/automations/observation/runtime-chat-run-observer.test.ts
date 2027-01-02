import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { observeAutomationChatRun } from './runtime-chat-run-observer'

// After a restart: a run that sends its own prompt is found by its run-derived message id, in a chat
// or a room; one sent before those ids existed settles failed once its chat is idle; a launched Chat
// run still needs its launch receipt.
const NOW = Date.parse('2026-11-25T09:00:00Z')
const run: AutomationRun = {
  id: 'run-7',
  automationId: 'auto-1',
  title: 'Daily report',
  scheduledFor: NOW,
  status: 'dispatched',
  trigger: 'manual',
  workspaceId: 'ws-1',
  sessionKind: 'chat',
  chatSessionId: 'chat-1',
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: NOW,
  dispatchedAt: NOW,
  createdAt: NOW
}

function chatWith(messageId: string, outcome: 'success' | 'failure'): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the run read uses
  return {
    sessionId: 'chat-1',
    cursor: { epoch: 'e', sequence: 1 },
    submissions: [
      {
        clientMessageId: messageId,
        fence: 1,
        payloadFingerprint: '',
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null
      }
    ],
    items: [
      {
        itemId: 'turn-1',
        body: {
          kind: 'turn',
          turnId: 'turn-1',
          state: 'completed',
          outcome,
          userItemId: agentJournalSubmissionKey(messageId)
        }
      },
      {
        itemId: 'reply-1',
        turnScope: { kind: 'turn', turnItemId: 'turn-1' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Report sent.' }]
        }
      }
    ]
  } as unknown as AgentJournalSnapshot
}

type Chat = {
  snapshot: AgentJournalSnapshot
  working: boolean
  workReads?: number
  operationRow?: unknown
  turnEnded?: () => void
  cancel?: () => void
  reads?: number
  journal?: unknown
  queued?: unknown
  publish?: (hint: unknown) => void
  afterSnapshot?: () => void | Promise<void>
  afterQueued?: () => void
  failureDetail?: string | Error
  refusedContinue?: boolean
  disposition?: 'pending' | 'ended'
  continuation?: AgentJournalSnapshot['submissions'][number] | null
  wake?: () => void
  window?: AgentJournalSnapshot
}

function observeAfterRestart(chat: Chat, sentByRun: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host reads the observer calls
  setStructuredAgentSessionHost({
    usageLimitContinue: {
      onDispositionChange: (listener: (id?: string) => void) => {
        chat.wake = () => listener('chat-1')
        return () => (chat.wake = undefined)
      },
      awaitLimitSwitch: async () => null,
      disposition: async () => chat.disposition ?? 'ended'
    },
    reads: {
      automationRun: async (_sessionId: string, messageId: string, inputIds: readonly string[]) => {
        chat.reads = (chat.reads ?? 0) + 1
        const { snapshot } = chat
        await chat.afterSnapshot?.()
        const asked = snapshot.submissions.some(({ clientMessageId: id }) =>
          [messageId, ...inputIds].includes(id)
        )
        return asked ? snapshot : { ...snapshot, submissions: [], items: [] }
      },
      queuedSendAnswer: async () => {
        const { queued } = chat
        chat.afterQueued?.()
        return queued ?? null
      }
    },

    journalReads: async () => ({
      queue: async () => ({ kind: 'get', card: null }),
      operationWindow: async () => ({ snapshot: chat.window }),
      turnContinuation: async () =>
        chat.continuation ?? (chat.refusedContinue ? chat.snapshot.submissions[1] : null),
      usageLimitSweepCut: async () => null,
      requestFailure: async () => {
        if (chat.failureDetail instanceof Error) {
          throw chat.failureDetail
        }
        return {
          submissions: [],
          items: [
            {
              itemId: 'err-1',
              turnScope: { kind: 'turn', turnItemId: 'turn-1' },
              body: {
                kind: 'status',
                tone: 'error',
                text: "Claude couldn't respond.",
                failure: chat.refusedContinue
                  ? agentSessionFailureFact('usageLimitReached', { usageLimit: {} })
                  : agentSessionFailureFact('providerUnavailable', {
                      detail: { text: chat.failureDetail ?? '', audience: 'log' }
                    })
              }
            }
          ]
        }
      }
    }),
    currentWork: async () => {
      chat.workReads = (chat.workReads ?? 0) + 1
      return { working: () => chat.working, hasActionablePrompt: () => false }
    },
    subscribeTurnCompletions: (listener: { emit: (event: unknown) => void }) => {
      chat.turnEnded = () =>
        listener.emit({ type: 'completion', completion: { sessionId: 'chat-1' } })
      return () => {}
    },
    observeConversationPublications: (
      _sessionId: string,
      observer: { next: (hint: unknown) => void }
    ) => {
      chat.publish = (hint) =>
        observer.next({ journal: chat.journal ?? null, source: 'local', ...Object(hint) })
      queueMicrotask(() => chat.publish?.({ kind: 'snapshot' }))
      return () => {}
    }
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the runtime calls the observer makes
  const runtime = {
    parts: {
      bots: { records: { list: () => [] } },
      host: {
        openAgentSessionRecordStore: async () => ({
          getOperationRow: () => chat.operationRow,
          getConversation: () => ({ provider: 'claude', location: { workspaceId: 'ws-1' } })
        }),
        requireStore: () => ({ listAutomations: () => [] })
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
  } as unknown as OrcaRuntimeService
  const controller = new AbortController()
  chat.cancel = () => controller.abort()
  return observeAutomationChatRun(runtime, run, controller.signal, sentByRun)
}

const derivedId = automationRunOperationId(run, 'run-message')

beforeEach(() => {
  // Only the clock: the run's 6-hour deadline counts from NOW.
  vi.useFakeTimers({ now: NOW + 60_000, toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
})

it('settles a run from its own turn after a restart, by how that turn ended', async () => {
  const finished = await observeAfterRestart(
    { snapshot: chatWith(derivedId, 'success'), working: false },
    true
  )
  expect(finished.status).toBe('completed')
  expect(finished.error).toBeNull()
  expect(finished.outputSnapshot?.content.trim()).toBe('Report sent.')

  const failed = await observeAfterRestart(
    { snapshot: chatWith(derivedId, 'failure'), working: false },
    true
  )
  expect(failed.status).toBe('dispatch_failed')
})

it('gives a run its turn’s usage only when no other message was steered into that turn', async () => {
  const key = (uuid: string) => agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid })
  const snapshot = chatWith(derivedId, 'success')
  const [sent] = snapshot.submissions
  const [turn, reply] = snapshot.items
  sent!.providerItemId = key('prompt')
  Object.assign(turn!.body, { startedAt: NOW, completedAt: NOW + 1_000 })
  reply!.itemId = key('reply')
  const steer = {
    ...sent!,
    clientMessageId: 'steer',
    providerItemId: key('steer'),
    answeredInTurn: { turnItemId: 'turn-1', via: 'steer' as const }
  }
  const observe = (submissions: AgentJournalSnapshot['submissions']) =>
    observeAfterRestart({ snapshot, window: { ...snapshot, submissions }, working: false }, true)

  expect((await observe([sent!])).claudeChatTurn).toMatchObject({
    promptUuid: 'prompt',
    replyUuid: 'reply'
  })
  const steered = await observe([sent!, steer])
  expect(steered.status).toBe('completed')
  expect(steered.claudeChatTurn).toBeUndefined()
})

// Every fake read is a microtask, so one macrotask lets the observer finish all it can do.
const observerIdle = () => new Promise((resolve) => setImmediate(resolve))
const RESET = { kind: 'reset', cursor: { epoch: 'e', sequence: 1 } }

function commitOf(items: unknown[], inputChanged = false) {
  return {
    kind: 'commit',
    cursor: { epoch: 'e', sequence: 2 },
    commit: { inputChanged, publication: { items, cards: [] } }
  }
}

it('keeps a reattached plain chat run open while the turn end is unproven', async () => {
  const ended = chatWith(derivedId, 'success')
  const chat: Chat = { snapshot: stillRunning(ended, 'unverifiable'), working: false }
  const completion = observeAfterRestart(chat, true)
  const settled: string[] = []
  void completion.then(({ status }) => settled.push(status))
  await observerIdle()
  try {
    expect(settled).toEqual([])
    chat.snapshot = ended
    chat.turnEnded?.()
    expect(await completion).toMatchObject({ status: 'completed' })
  } finally {
    chat.cancel?.()
  }
})

function stillRunning(
  ended: AgentJournalSnapshot,
  state: 'running' | 'unverifiable' = 'running'
): AgentJournalSnapshot {
  const [turn] = ended.items
  const body = { ...turn.body, state, outcome: undefined }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same turn row before its end
  return { ...ended, items: [{ ...turn, body }] } as unknown as AgentJournalSnapshot
}

function watch(chat: Chat) {
  const seen: { settled?: Awaited<ReturnType<typeof observeAfterRestart>> } = {}
  void observeAfterRestart(chat, true).then(
    (value) => (seen.settled = value),
    () => {}
  )
  return seen
}

it('settles a run whose turn ends right after the run was read as still going', async () => {
  const ended = chatWith(derivedId, 'success')
  const chat: Chat = { snapshot: stillRunning(ended), working: true }
  const seen = watch(chat)
  await observerIdle()

  // The end is saved once this read has its answer, and announced only after the read is over.
  chat.afterSnapshot = () => {
    chat.snapshot = ended
  }
  chat.publish?.(RESET)
  await observerIdle()
  expect(chat.snapshot).toBe(ended)
  expect(seen.settled).toBeUndefined()

  chat.publish?.(commitOf([ended.items[0]]))
  await observerIdle()
  expect(seen.settled?.status).toBe('completed')
  expect(seen.settled?.outputSnapshot?.content.trim()).toBe('Report sent.')
})

it('keeps the real turn failure when a linked Continue never started after restart', async () => {
  const snapshot = chatWith(derivedId, 'failure')
  snapshot.submissions.push({
    ...snapshot.submissions[0]!,
    clientMessageId: 'continue',
    continuesTurnItemId: 'turn-1',
    dispatchState: 'rejected',
    rejection: agentSessionFailureFact('hostStopped', {})
  })
  const result = await observeAfterRestart(
    { snapshot, working: false, refusedContinue: true },
    true
  )
  expect(result.status).toBe('dispatch_failed')
  expect(result.error).toMatch(/usage limit/i)
  expect(result.error).not.toMatch(/again|never received/i)
})

it('settles a finished chat with its true result when Orca restarts past the 6-hour limit', async () => {
  vi.useFakeTimers({
    now: NOW + 7 * 60 * 60 * 1000,
    toFake: ['Date', 'setTimeout', 'clearTimeout']
  })
  let releaseRead: (() => void) | undefined
  const chat: Chat = {
    snapshot: chatWith(derivedId, 'success'),
    working: false,
    // A real journal read takes longer than the 1 ms overdue timer.
    afterSnapshot: () =>
      new Promise<void>((resolve) => {
        releaseRead = resolve
      })
  }
  const pending = observeAfterRestart(chat, true)
  await observerIdle()
  await vi.advanceTimersByTimeAsync(25)
  releaseRead?.()
  const result = await pending
  expect(result.status).toBe('completed')
  expect(result.error).toBeNull()
  expect(result.outputSnapshot?.content.trim()).toBe('Report sent.')
})

it('settles an overdue chat whose end arrives 300 ms after the first read says running', async () => {
  vi.useFakeTimers({
    now: NOW + 7 * 60 * 60 * 1000,
    toFake: ['Date', 'setTimeout', 'clearTimeout']
  })
  const ended = chatWith(derivedId, 'success')
  const chat: Chat = { snapshot: stillRunning(ended), working: true }
  const pending = observeAfterRestart(chat, true)
  await observerIdle()
  await vi.advanceTimersByTimeAsync(300)
  chat.snapshot = ended
  chat.publish?.(commitOf([ended.items[0]]))
  const result = await pending
  expect(result.status).toBe('completed')
  expect(result.error).toBeNull()
  expect(result.outputSnapshot?.content.trim()).toBe('Report sent.')
})

it('still times out a chat that is still running when Orca restarts past the 6-hour limit', async () => {
  vi.useFakeTimers({
    now: NOW + 7 * 60 * 60 * 1000,
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance']
  })
  const chat: Chat = {
    snapshot: stillRunning(chatWith(derivedId, 'success')),
    working: true
  }
  const pending = observeAfterRestart(chat, true)
  await observerIdle()
  await vi.advanceTimersByTimeAsync(60_000)
  const result = await pending
  expect(chat.reads).toBeGreaterThanOrEqual(1)
  expect(result.status).toBe('dispatch_failed')
  expect(result.errorCode).toBe('agentNoResultWithin6h')
})

it('suspends the 6-hour limit while waiting for a usage reset and arms a fresh one on continue', async () => {
  vi.useFakeTimers({
    now: NOW + 60_000,
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance']
  })
  const limited = chatWith(derivedId, 'failure')
  const chat: Chat = { snapshot: limited, working: false, disposition: 'pending' }
  const seen = watch(chat)
  const step = async (hours: number) => {
    await observerIdle()
    await vi.advanceTimersByTimeAsync(hours * 3_600_000)
    await observerIdle()
  }
  await step(7)
  expect(seen.settled).toBeUndefined()

  const continued = chatWith('continue-1', 'success')
  Object.assign(continued.submissions[0]!, {
    continuesTurnItemId: 'turn-1',
    handedOverAt: Date.now()
  })
  continued.items[0]!.itemId = 'turn-2'
  continued.items[1]!.turnScope = { kind: 'turn', turnItemId: 'turn-2' }
  const merge = (next: AgentJournalSnapshot): AgentJournalSnapshot => ({
    ...next,
    submissions: [...limited.submissions, ...next.submissions],
    items: [...limited.items, ...next.items]
  })
  Object.assign(chat, {
    snapshot: merge(stillRunning(continued)),
    continuation: continued.submissions[0],
    disposition: 'ended'
  })
  chat.wake?.()
  await step(5)
  expect(seen.settled).toBeUndefined()
  chat.snapshot = merge(continued)
  chat.publish?.(commitOf([continued.items[0]]))
  await observerIdle()
  expect(seen.settled?.status).toBe('completed')
  expect(seen.settled?.outputSnapshot?.content.trim()).toBe('Report sent.')
})
