import { join } from 'node:path'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../../../../codex/app-server/codex-app-server-connection-types'
import type { openCodexAppServerConnection } from '../../../../codex/app-server/codex-app-server-connection'
import { computeAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { attachFingerprintFields } from '../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { isRecord } from '../../../rpc/orchestration/callers/session.test-fixture'

const WORKSPACE = 'workspace-1'

export type FakeConnection = Omit<CodexAppServerConnection, 'closed'> & {
  closed: boolean
  handlers: CodexAppServerConnectionHandlers
  threadId: string | null
  /** Every JSON-RPC method the adapter called, in order. */
  methods: string[]
  /** Each accepted turn, with the id the fake gave it (numbered across every connection). */
  turns: { clientUserMessageId: string; text: string; turnId: string }[]
  /** Messages steered into a running turn, as Codex takes them. */
  steers: { expectedTurnId: string; clientUserMessageId: string; text: string }[]
}

/** How the fake provider misbehaves; reset before each test. */
export const providerFaults: {
  dieBeforeEveryEcho: boolean
  refuseTurnStarts: number
  /** Refuses every start with this error while set. */
  refuseStart: (() => Error) | null
  /** How long a start takes before it answers. */
  startDelayMs: number
  /** Kills the app-server while it takes a turn: its exit and the failed call, in either order. */
  crashOnTurnStart: 'off' | 'exit-then-throw' | 'throw-then-exit'
  starts: number
  turnStarts: number
} = {
  dieBeforeEveryEcho: false,
  refuseTurnStarts: 0,
  refuseStart: null,
  startDelayMs: 0,
  crashOnTurnStart: 'off',
  starts: 0,
  turnStarts: 0
}

export function fakeCodex() {
  const connections: FakeConnection[] = []
  let turnCounter = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake answering the JSON-RPC calls the adapter makes, as the shipped integration test does.
  const openConnection = (async (_launch, handlers = {}) => {
    providerFaults.starts += 1
    if (providerFaults.startDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, providerFaults.startDelayMs))
    }
    if (providerFaults.refuseStart) {
      throw providerFaults.refuseStart()
    }
    const connection: FakeConnection = {
      handlers,
      threadId: null,
      methods: [],
      turns: [],
      steers: [],
      pid: 4321,
      closed: false,
      request: async (method, params) => {
        connection.methods.push(method)
        const input = isRecord(params) ? params : {}
        if (method === 'thread/start') {
          connection.threadId = `thread-${connections.length}`
          return { thread: { id: connection.threadId } }
        }
        if (method === 'thread/resume') {
          connection.threadId = String(input.threadId)
          return { thread: { id: connection.threadId } }
        }
        if (method === 'turn/start') {
          providerFaults.turnStarts += 1
          if (providerFaults.crashOnTurnStart === 'exit-then-throw') {
            connection.handlers.onExit?.(new Error('app-server crashed'))
            throw new Error('connection closed')
          }
          if (providerFaults.crashOnTurnStart === 'throw-then-exit') {
            setTimeout(() => connection.handlers.onExit?.(new Error('app-server crashed')), 0)
            throw new Error('connection closed')
          }
          if (providerFaults.refuseTurnStarts > 0) {
            providerFaults.refuseTurnStarts -= 1
            throw new Error('turn/start refused')
          }
          turnCounter += 1
          connection.turns.push({
            clientUserMessageId: String(input.clientUserMessageId),
            text: JSON.stringify(input.input),
            turnId: `turn-${turnCounter}`
          })
          if (providerFaults.dieBeforeEveryEcho) {
            setTimeout(() => connection.handlers.onExit?.(new Error('provider died')), 0)
          }
          return { turn: { id: `turn-${turnCounter}` } }
        }
        if (method === 'model/list') {
          return {
            data: [
              {
                model: 'gpt-live',
                displayName: 'GPT Live',
                hidden: false,
                supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Balanced' }],
                defaultReasoningEffort: 'medium',
                isDefault: true
              }
            ],
            nextCursor: null
          }
        }
        if (method === 'turn/steer') {
          connection.steers.push({
            expectedTurnId: String(input.expectedTurnId),
            clientUserMessageId: String(input.clientUserMessageId),
            text: JSON.stringify(input.input)
          })
          return { turnId: input.expectedTurnId }
        }
        return {}
      },
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => {
        connection.closed = true
        return true
      }
    }
    connections.push(connection)
    return connection
  }) as typeof openCodexAppServerConnection
  return { connections, openConnection }
}

let operations = 0
export function operationId(): string {
  operations += 1
  return `${Date.now()}-${operations.toString(16).padStart(32, '0')}`
}

/** `folder` attaches it in a folder workspace instead of the git worktree. */
export function attachParams(sessionId: string, fixtureRoot: string, folder?: string) {
  const params = {
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: folder ? `folder:${folder}` : WORKSPACE,
      workspaceKind: folder ? ('folder' as const) : ('git-worktree' as const)
    },
    provider: 'codex' as const,
    agent: 'codex' as const,
    accountHome: { variable: 'CODEX_HOME' as const, path: join(fixtureRoot, 'codex-home') },
    runtimeKind: 'native' as const
  }
  const envelope = {
    sessionId,
    clientOperationId: operationId(),
    expectedRuntimeFence: null,
    payloadFingerprint: ''
  }
  return {
    ...params,
    envelope: {
      ...envelope,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.attach',
        sessionId,
        fields: attachFingerprintFields({ ...params, envelope })
      })
    }
  }
}

export function resetProviderFaults(): void {
  operations = 0
  providerFaults.dieBeforeEveryEcho = false
  providerFaults.refuseTurnStarts = 0
  providerFaults.refuseStart = null
  providerFaults.startDelayMs = 0
  providerFaults.crashOnTurnStart = 'off'
  providerFaults.starts = 0
  providerFaults.turnStarts = 0
}

/** A chat got the whole orchestration message: its subject and its reply command. */
export function isWholeMail(text: string): boolean {
  return text.includes('\nSubject: ') && /\[[^\]\n]*: orca(-dev)? orchestration /.test(text)
}

export function turnText(turn: { text: string }): string {
  const input: unknown = JSON.parse(turn.text)
  return Array.isArray(input)
    ? input.map((item: unknown) => (isRecord(item) ? String(item.text) : '')).join('')
    : ''
}
