import { structuredAgentSessionTabId } from '../../src/shared/agent-session/view/structured-agent-session-projection'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../src/shared/remote-runtime/protocol/protocol-version'
import type { RpcRequest, RpcRespond, RpcResponse } from './mock-server-rpc-handlers'

/** Temporary: one chat stopped at its usage limit, whose queue the check fills and reads back. */
export type MockLimitedQueue = {
  resetsAt: number
  continueAt: number
  queued: { id: string; text: string; mail?: boolean }[]
  /** Every queue request the page sent, with the message ids it named. */
  seen: { method: string; ids: string[] }[]
  queuePause?: { reason: 'stopped' } | null
  publish?: () => void
}

const sessionId = 'limited-chat'
const cursor = { epoch: 'mock-epoch', sequence: 4 }
const turnId = 'mock-turn'
const tabId = structuredAgentSessionTabId(sessionId)
const CAPABILITIES = [
  'agent-session.queued-messages.v2',
  'agent-session.queue-batch.v1',
  'agent-session.status-feed.v1',
  'agent-session.subscribe-installs-host.v1',
  'agent-session.usage-limit-auto-continue.v1'
]
const words = (role: string, text: string) => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})

function page(resetsAt: number) {
  const at = Date.now() - 60_000
  const failure = { kind: 'usageLimitReached', usageLimit: { window: 'session', resetsAt } }
  const turn = { kind: 'turn', turnId, userItemId: 'mock-user', state: 'completed' }
  const bodies = [
    ['mock-user', words('user', 'Add tests for the cart total.')],
    [turnId, { ...turn, outcome: 'failure', startedAt: at, completedAt: at }],
    ['mock-reply', words('assistant', 'Two tests are left.')],
    [
      'mock-limit',
      { kind: 'status', tone: 'warning', text: 'Claude hit its session limit.', failure }
    ]
  ]
  return {
    sessionId,
    epoch: cursor.epoch,
    fence: 1,
    direction: 'tail',
    removedItemIds: [],
    submissions: [],
    hasOlder: false,
    hasNewer: false,
    window: { oldest: { ...cursor, sequence: 1 }, newest: cursor, nextCursor: cursor },
    items: bodies.map(([itemId, body], index) => {
      const turnScope = index > 1 ? { kind: 'turn', turnItemId: turnId } : { kind: 'thread' }
      return { itemId, body, revision: 1, sequence: index + 1, observedAt: at, turnScope }
    })
  }
}

function queue({ queued, queuePause }: MockLimitedQueue) {
  const party = { address: 'mock-reviewer', terminalHandle: 'mock-reviewer', orcaSessionId: null }
  const senders = [{ party, name: 'Mock reviewer', agent: 'codex' }]
  const from = { kind: 'agent', senders, orchestration: null }
  return queued.map(({ id, text, mail }, position) => ({
    messageId: id,
    position,
    state: 'waiting',
    // A computer never marks a paused queue.
    ...(queuePause ? {} : { limitHeld: true }),
    ...(position === 0 ? { batchRevision: queued.map((each) => each.id).join() } : {}),
    body: { ...words('user', text), ...(mail ? { from } : {}) }
  }))
}

export function handleMockLimitedQueueRequest(
  request: RpcRequest,
  respond: RpcRespond,
  success: (id: string, result: unknown, streaming?: boolean) => RpcResponse,
  worktree = 'mock',
  limited?: MockLimitedQueue
): boolean {
  if (!limited) {
    return false
  }
  const answer = (result: unknown) => respond(success(request.id, result))
  const stream = (event: unknown) => respond(success(request.id, event, true))
  const saw = (method: string, ids: string[]) => limited.seen.push({ method, ids })
  const refusal = {
    code: 'agent_session_operation_invalid',
    details: { reason: 'usageLimitReached' },
    message: 'This chat is at its usage limit.'
  }
  const params = request.params ?? {}
  const id = String(params.messageId)
  const chat = { sessionId, fence: 1, queuePause: null }
  const tab = { type: 'agent-session', id: tabId, title: 'Limited chat', sessionId }
  const tabs = {
    worktree,
    publicationEpoch: 'mock-limited',
    snapshotVersion: 1,
    activeGroupId: 'g',
    activeTabId: tabId,
    activeTabType: 'agent-session',
    tabGroups: [{ id: 'g', activeTabId: tabId, tabOrder: [tabId] }],
    tabs: [{ ...tab, agent: 'claude', isActive: true }]
  }
  switch (request.method) {
    case 'status.get':
      answer({
        runtimeId: 'mock-runtime',
        protocolVersion: RUNTIME_PROTOCOL_VERSION,
        minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
        capabilities: CAPABILITIES,
        graphStatus: 'ready',
        windowCount: 1,
        tabCount: 1,
        terminalCount: 0
      })
      return true
    case 'session.tabs.list':
      answer(tabs)
      return true
    case 'session.tabs.subscribe':
      stream({ type: 'snapshot', ...tabs })
      stream({ type: 'updated', ...tabs })
      return true
    case 'agentSession.subscribeStatus': {
      const { resetsAt, continueAt } = limited
      const usageLimitContinue = { turnItemId: turnId, resetsAt, continueAt, state: 'off' }
      const summary = { sessionId, workspaceId: worktree, agent: 'claude', status: 'idle' }
      const session = { ...summary, latestPrompt: '', updatedAt: Date.now(), usageLimitContinue }
      stream({ type: 'snapshot', sessions: [session] })
      return true
    }
    case 'agentSession.subscribe':
      limited.publish = () => {
        const batch = { cursor, items: [], removedItemIds: [], submissions: [] }
        const { queuePause = null } = limited
        stream({ ...chat, queuePause, type: 'batch', batch, queuedMessages: queue(limited) })
      }
      stream({
        ...chat,
        type: 'snapshot',
        page: page(limited.resetsAt),
        queuedMessages: queue(limited)
      })
      return true
    case 'agentSession.queuedMessageSend':
      saw('Send now', [id])
      answer({ ok: false, refusal })
      return true
    case 'agentSession.queuedMessagesSendAll':
      saw('Send all', JSON.parse(JSON.stringify(params.batch)).messageIds)
      answer({ ok: false, refusal })
      return true
    case 'agentSession.queuedMessageDelete': {
      saw('Delete', [id])
      limited.queued = limited.queued.filter((each) => each.id !== id)
      const value = { deleted: true, messageId: id }
      answer({ ok: true, replayed: false, fence: 1, cursor, value })
      limited.publish?.()
      return true
    }
    default:
      return false
  }
}
