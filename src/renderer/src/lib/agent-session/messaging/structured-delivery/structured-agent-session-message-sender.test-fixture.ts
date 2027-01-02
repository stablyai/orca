import { vi, type Mock } from 'vitest'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import { getStructuredAgentSessionPendingSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { returnStructuredAgentSessionSendIfLost } from './structured-agent-session-lost-send-return'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from './structured-agent-session-message-sender'
import { registerStructuredAgentSessionLostSendReturn } from './structured-agent-session-send-dispatch'
import { noteStructuredAgentSessionFence } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'

type MessageSenderFixtureMocks = {
  call: Mock
  compatible: Mock<() => Promise<void>>
  handBack: Mock<(...args: unknown[]) => boolean>
}

const awayBridge = vi.hoisted(() => {
  const originalWindow = globalThis.window
  if (originalWindow?.api?.orcaAway) {
    return { originalWindow, installed: false, setSince: (_since: number | null) => {} }
  }
  let setSince: (since: number | null) => void = () => {}
  const orcaAway = {
    readSince: async () => null,
    onSinceChanged: (cb: (since: number | null) => void) => ((setSince = cb), () => {}),
    retry: async () => {}
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: { orcaAway } } })
  return { originalWindow, installed: true, setSince: (since: number | null) => setSince(since) }
})

const mocks: MessageSenderFixtureMocks = vi.hoisted(() => ({
  call: vi.fn(),
  compatible: vi.fn(async (): Promise<void> => undefined),
  handBack: vi.fn((): boolean => true)
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  structuredAgentSessionHostSupports: vi.fn(async () => true),
  structuredAgentSessionHostCapabilityState: vi.fn(async () => 'supported')
}))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: mocks.compatible
}))
vi.mock('./structured-agent-session-message-hand-back', () => ({
  handBackStructuredAgentSessionMessage: mocks.handBack
}))

if (awayBridge.installed) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: awayBridge.originalWindow
  })
}

const SESSION = 'session-1'
const target = { kind: 'local' } as const

export type Deferred = { resolve: (value: unknown) => void; reject: (error: unknown) => void }

function deferredCalls(): Deferred[] {
  const calls: Deferred[] = []
  mocks.call.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        calls.push({ resolve, reject })
      })
  )
  return calls
}

function submission(
  clientMessageId: string,
  dispatchState: AgentJournalSubmission['dispatchState'],
  extra: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the sender reads.
  return { clientMessageId, dispatchState, submittedAt: 1, ...extra } as AgentJournalSubmission
}

function okSubmission(clientMessageId: string, dispatchState: 'pending' | 'accepted') {
  return {
    ok: true,
    replayed: false,
    fence: 1,
    cursor: { epoch: 'e', sequence: 1 },
    value: { clientMessageId, submission: submission(clientMessageId, dispatchState) }
  }
}

const refusedSend = {
  ok: false,
  refusal: { code: 'agent_session_conflict', message: 'busy', details: { reason: 'chatStarting' } }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve()
  }
}

function send(
  text: string,
  extra: Partial<Parameters<typeof sendStructuredAgentSessionMessage>[0]> = {}
) {
  const sent = sendStructuredAgentSessionMessage({ sessionId: SESSION, target, text, ...extra })
  if (!sent) {
    throw new Error(`refused: ${text}`)
  }
  return sent
}

function sendCalls(): number {
  return mocks.call.mock.calls.filter((call) => call[1] === 'agentSession.send').length
}

function phases(): string[] {
  return getStructuredAgentSessionPendingSends(SESSION).map(
    (entry) =>
      `${entry.body.blocks[0]?.type === 'text' ? entry.body.blocks[0].text : ''}:${entry.phase}`
  )
}

function backendUnavailable(): Error & { code: string } {
  return Object.assign(new Error('Orca backend is unavailable'), { code: 'backend_unavailable' })
}

function claudeNotices() {
  return structuredAgentSessionDeliveryNotices({
    pending: getStructuredAgentSessionPendingSends(SESSION),
    submissions: [],
    agentName: 'Claude',
    startFailures: []
  })
}

async function withLocalBackendWindow(
  run: (ready: { fire: (incarnation: string) => void; size: () => number }) => Promise<void>
): Promise<void> {
  registerStructuredAgentSessionLostSendReturn(returnStructuredAgentSessionSendIfLost)
  const readyListeners = new Set<(incarnation: string) => void>()
  const originalWindow = globalThis.window
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      api: {
        orcaAway: {
          readSince: async () => null,
          onSinceChanged: () => () => {},
          retry: async () => {}
        },
        agentStatus: {
          onBackendReady: (cb: (incarnation: string) => void) => {
            readyListeners.add(cb)
            return () => readyListeners.delete(cb)
          }
        }
      }
    }
  })
  try {
    await run({
      fire: (incarnation) => {
        for (const listener of Array.from(readyListeners)) {
          listener(incarnation)
        }
      },
      size: () => readyListeners.size
    })
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
  }
}

const handBackIds = () => mocks.handBack.mock.calls.map((call) => call[1])

function resetLocalCase(): void {
  resetStructuredAgentSessionSendsForTests()
  noteStructuredAgentSessionFence(SESSION, 4)
  mocks.call.mockReset()
  mocks.handBack.mockClear()
}

function mockLocalBackend(onCheck: (ask: number) => unknown, isUp: () => boolean): () => number {
  let asks = 0
  mocks.call.mockImplementation(async (_target, method, params) => {
    if (method === 'agentSession.sendRecorded') {
      return onCheck(++asks)
    }
    if (!isUp()) {
      throw backendUnavailable()
    }
    return okSubmission(params.envelope.clientOperationId, 'accepted')
  })
  return () => asks
}

function deferredSendWithCheck(deferSecond = false): {
  resolveFirst: (value: unknown) => void
  resolveSecond: (value: unknown) => void
  resolveCheck: (value: unknown) => void
} {
  let resolveFirst!: (value: unknown) => void
  let resolveSecond!: (value: unknown) => void
  let resolveCheck!: (value: unknown) => void
  mocks.call.mockImplementation((_target, method, params) =>
    method === 'agentSession.sendRecorded'
      ? new Promise((resolve) => (resolveCheck = resolve))
      : sendCalls() === 1
        ? new Promise((resolve) => (resolveFirst = resolve))
        : deferSecond && sendCalls() === 2
          ? new Promise((resolve) => (resolveSecond = resolve))
          : Promise.resolve(okSubmission(params.envelope.clientOperationId, 'accepted'))
  )
  return {
    resolveFirst: (value) => resolveFirst(value),
    resolveSecond: (value) => resolveSecond(value),
    resolveCheck: (value) => resolveCheck(value)
  }
}

export {
  awayBridge,
  mocks,
  SESSION,
  target,
  deferredCalls,
  submission,
  okSubmission,
  refusedSend,
  flush,
  send,
  sendCalls,
  phases,
  backendUnavailable,
  claudeNotices,
  withLocalBackendWindow,
  handBackIds,
  resetLocalCase,
  mockLocalBackend,
  deferredSendWithCheck
}
