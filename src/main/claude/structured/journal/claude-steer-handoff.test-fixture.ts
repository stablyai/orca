import { expect } from 'vitest'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalItemBody,
  AgentJournalTurnLifecycle
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'

export const SESSION = '00000000-0000-4000-8000-00000000c1a1'

export const root = { session_id: SESSION, parent_tool_use_id: null }
export const chatIdentity = {
  sessionId: 'chat-1',
  workspaceId: 'workspace-1',
  hostId: 'local',
  agent: 'claude' as const,
  providerHandle: null
}
export const groupPrompt = () => ({
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text: 'Reply in group' }]
})

export function sentUuid(message: Record<string, unknown> | undefined): string {
  if (typeof message?.uuid !== 'string') {
    throw new Error('expected dispatched Claude message to carry a string uuid')
  }
  return message.uuid
}

export function openHarness(options?: {
  holdInterrupt?: boolean
  sink?: StructuredAgentSessionEventSink
  onReceipt?: (settlement: ClaudeLateDispatchOutcome) => void
}) {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const sent: Record<string, unknown>[] = []
  const writes: { identity: AgentJournalItemIdentity; body: AgentJournalItemBody }[] = []
  const itemsById = new Map<string, AgentJournalItemBody>()
  const lateSettlements: ({ sessionId: string } & ClaudeLateDispatchOutcome)[] = []

  const sink: StructuredAgentSessionEventSink = {
    appendItem: (identity, body) => {
      writes.push({ identity, body })
      itemsById.set(agentJournalItemKey(identity), body)
    },
    appendTombstone: () => {},
    publish: () => {}
  }

  let tick = 10_000
  const adapter = new ClaudeStructuredSessionAdapter({
    now: () => tick,
    onDispatchSettledLate: (settlement) => {
      lateSettlements.push(settlement)
      options?.onReceipt?.(settlement)
    },
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: SESSION },
      cwd: '/tmp/claude-steer-handoff',
      claudeConfigDir: '/tmp/claude-steer-handoff-config',
      providerSessionId: SESSION,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    openConnection: async (_launch, connectionHandlers) => {
      handlers = connectionHandlers ?? {}
      const connection: ClaudeStreamJsonConnection = {
        pid: 4242,
        spawned: Promise.resolve(),
        closed: false,
        exitVerdict: { root: 'live', tree: 'live' },
        send: async (message, beforeDispatch) => {
          if (beforeDispatch) {
            await beforeDispatch()
          }
          sent.push(message)
        },
        close: async () => true,
        interrupt: () =>
          options?.holdInterrupt ? new Promise(() => {}) : Promise.resolve(undefined),
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode: async () => {},
        applyFlagSettings: async () => {},
        stopTask: async () => {},
        backgroundTask: async () => false,
        supportedModels: async () => [],
        mcpServerStatus: async () => [],
        initializationResult: async () => ({
          commands: [],
          output_style: 'default',
          available_output_styles: ['default'],
          models: [],
          account: {}
        }),
        getSettings: async () => ({}),
        getContextUsage: async () => ({
          categories: [],
          totalTokens: 0,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          percentage: 0,
          model: 'claude-haiku-4-5-20251001',
          isAutoCompactEnabled: true,
          memoryFiles: [],
          mcpTools: [],
          agents: []
        }),
        renameSession: async () => {}
      }
      return connection
    }
  })

  const emit = (at: number, message: Record<string, unknown>) => {
    tick = at
    handlers.onMessage?.({ ...root, ...message })
  }

  const startSession = async () => {
    await adapter.acquire({
      identity: chatIdentity,
      fence: 1,
      spawnToken: 'spawn-1',
      events: options?.sink ?? sink
    })
  }

  const openFirstTurn = async (claudeCodeVersion: string | null = '2.1.339'): Promise<string> => {
    await adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'client-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'merge it' }] },
      fence: 1
    })
    const promptUuid = sentUuid(sent[0])
    emit(10_747, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'running',
      uuid: 'st-1'
    })
    emit(10_750, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'queued',
      uuid: 'lc-1'
    })
    emit(10_755, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'started',
      uuid: 'lc-2'
    })
    emit(10_770, {
      type: 'system',
      subtype: 'init',
      model: 'claude-haiku-4-5-20251001',
      permissionMode: 'default',
      ...(claudeCodeVersion ? { claude_code_version: claudeCodeVersion } : {}),
      uuid: 'init-1'
    })
    emit(10_787, { type: 'system', subtype: 'status', status: 'requesting', uuid: 'status-1' })
    emit(11_872, {
      type: 'user',
      uuid: promptUuid,
      isReplay: true,
      message: { role: 'user', content: [{ type: 'text', text: 'merge it' }] }
    })
    emit(11_873, {
      type: 'stream_event',
      uuid: 'se-1',
      event: {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-4-5-20251001',
          content: []
        }
      }
    })
    emit(11_873, {
      type: 'stream_event',
      uuid: 'se-2',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' }
      }
    })
    return promptUuid
  }

  const turnWrites = (): AgentJournalTurnLifecycle[] =>
    writes.flatMap((write) => {
      const turn = readAgentJournalTurn(write.body)
      return turn ? [turn] : []
    })

  const finalTurns = (): AgentJournalTurnLifecycle[] =>
    [...itemsById.values()].flatMap((body) => {
      const turn = readAgentJournalTurn(body)
      return turn ? [turn] : []
    })

  const failureKinds = (): (string | undefined)[] =>
    [...itemsById.values()].flatMap((body) =>
      body.kind === 'status' && body.tone === 'error'
        ? [readAgentSessionFailureFact('failure' in body ? body.failure : undefined)?.kind]
        : []
    )

  return {
    adapter,
    sent,
    emit,
    startSession,
    openFirstTurn,
    turnWrites,
    finalTurns,
    failureKinds,
    lateSettlements
  }
}

export const echo = (h: ReturnType<typeof openHarness>, at: number, uuid: string) =>
  h.emit(at, {
    type: 'user',
    uuid,
    isReplay: true,
    message: { role: 'user', content: groupPrompt().blocks }
  })

export const reply = (h: ReturnType<typeof openHarness>, at: number, input?: string) =>
  h.emit(at, {
    type: 'assistant',
    uuid: 'assistant-a',
    user_message_uuid: input,
    message: { id: 'msg_a', role: 'assistant', content: [{ type: 'text', text: 'Reply' }] }
  })

export async function dispatch(
  h: ReturnType<typeof openHarness>,
  number: number,
  body = groupPrompt()
): Promise<string> {
  await h.adapter.dispatch({
    sessionId: 'chat-1',
    clientMessageId: `group-post-${number}`,
    body,
    requestedAt: 10_000 + number,
    fence: 1
  })
  return sentUuid(h.sent[number - 1])
}

export const stop = async (
  h: ReturnType<typeof openHarness>,
  at: number,
  correlation: string | { user_message_uuid?: string; user_message_uuids?: string[] }
) => {
  await expect(
    h.adapter.cancelTurn({ sessionId: chatIdentity.sessionId, fence: 1 })
  ).resolves.toMatchObject({ cancelled: true })
  h.emit(at, {
    type: 'result',
    uuid: 'stop-result',
    subtype: 'error_during_execution',
    is_error: true,
    terminal_reason: 'aborted_streaming',
    ...(typeof correlation === 'string' ? { user_message_uuids: [correlation] } : correlation)
  })
}
