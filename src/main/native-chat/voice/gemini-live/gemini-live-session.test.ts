import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import type { AgentSessionGeminiLiveEvent } from '../../../../shared/agent-session/gemini-live-voice'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { GeminiLiveVoiceRegistry } from './gemini-live-registry'
import type { GeminiLiveHost, GeminiLiveSocketLike } from './gemini-live-session'
import { DELEGATE_TO_CHAT_AGENT_TOOL_NAME } from './gemini-live-protocol'

class FakeGeminiSocket extends EventEmitter implements GeminiLiveSocketLike {
  readyState: number = WebSocket.CONNECTING
  bufferedAmount = 0
  readonly sent: Record<string, unknown>[] = []
  closed = false

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(): void {
    this.closed = true
    this.readyState = WebSocket.CLOSED
  }

  open(): void {
    this.readyState = WebSocket.OPEN
    this.emit('open')
  }

  receive(payload: Record<string, unknown>): void {
    this.emit('message', JSON.stringify(payload))
  }
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

function createFakeHost(sessionId = 'session-1') {
  let turnItems: AgentJournalRenderItem[] = []
  let submissions: Record<string, unknown>[] = []
  let pendingPrompt: { turnItemId: string; itemId: string; kind: 'approval' | 'question' } | null =
    null
  const completionListeners = new Set<(event: unknown) => void>()
  const persistedNotes: unknown[] = []
  const sendCalls: { clientMessageId: string; text: string }[] = []
  const cancelCalls: { turnId?: string }[] = []

  const host = {
    deps: {
      store: {
        getConversation: (id: string) =>
          id === sessionId ? { sessionId, currentFence: 3, provider: 'claude' } : null
      }
    },
    sessionAgent: (id: string) => (id === sessionId ? 'claude' : null),
    history: async () => ({
      ok: true,
      page: {
        items: [
          {
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Previous root request' }]
            }
          },
          {
            agentId: 'helper',
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'Private helper reply' }]
            }
          }
        ]
      }
    }),
    captureAgentStartDestination: async () => ({ sessionId, epoch: 'epoch-1', contextId: null }),
    appendAgentStart: async (_dest: unknown, entry: unknown) => {
      persistedNotes.push(entry)
      return true
    },
    send: vi.fn(
      async (
        _caller: unknown,
        params: { envelope: { clientOperationId: string }; body: { blocks: { text: string }[] } }
      ) => {
        const id = params.envelope.clientOperationId
        const text = params.body.blocks[0]?.text ?? ''
        sendCalls.push({ clientMessageId: id, text })
        const fingerprint = agentSessionSendBodyFingerprint(sessionId, params.body as never)
        submissions = [
          ...submissions,
          {
            clientMessageId: id,
            dispatchState: 'accepted',
            payloadFingerprint: fingerprint
          }
        ]
        turnItems = [
          ...turnItems,
          {
            itemId: agentJournalSubmissionKey(id),
            sequence: turnItems.length + 1,
            body: params.body
          } as unknown as AgentJournalRenderItem
        ]
        return { ok: true, value: { clientMessageId: id, commandFingerprint: 'fp-cmd' } }
      }
    ),
    waitForSendSettlement: vi.fn(async () => null),
    cancel: vi.fn(async (_caller: unknown, params: { turnId?: string }) => {
      cancelCalls.push({ turnId: params.turnId })
      return { ok: true, value: {} }
    }),
    subscribeTurnCompletions: (sub: { emit: (event: unknown) => void }) => {
      completionListeners.add(sub.emit)
      return () => completionListeners.delete(sub.emit)
    },
    observeConversationPublications: () => () => {},
    currentWork: () => ({
      actionablePrompts: () =>
        pendingPrompt
          ? [
              {
                itemId: pendingPrompt.itemId,
                turnScope: { kind: 'turn', turnItemId: pendingPrompt.turnItemId },
                body: { kind: pendingPrompt.kind, resolution: { state: 'pending' } }
              }
            ]
          : []
    }),
    journalReads: async () => ({
      queue: async () => ({ kind: 'get', card: null }),
      operationWindow: async () => ({
        snapshot: {
          cursor: { epoch: 'epoch-1', sequence: turnItems.length },
          items: turnItems,
          submissions
        }
      })
    })
  } as unknown as GeminiLiveHost

  const setTurnState = (opts: {
    turnItemId: string
    turnId: string
    userMessageId: string
    state: 'running' | 'completed'
    outcome?: 'success' | 'failure' | 'cancellation'
    assistantText?: string
    prompt?: { itemId: string; kind: 'approval' | 'question' } | null
  }) => {
    pendingPrompt = opts.prompt ? { ...opts.prompt, turnItemId: opts.turnItemId } : null
    const base = turnItems.filter(
      (item) => item.itemId !== opts.turnItemId && item.itemId !== `${opts.turnItemId}:reply`
    )
    if (opts.assistantText) {
      base.push({
        itemId: `${opts.turnItemId}:reply`,
        sequence: base.length + 1,
        turnScope: { kind: 'turn', turnItemId: opts.turnItemId },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: opts.assistantText }]
        }
      } as unknown as AgentJournalRenderItem)
    }
    base.push({
      itemId: opts.turnItemId,
      sequence: base.length + 1,
      turnScope: { kind: 'turn', turnItemId: opts.turnItemId },
      body: {
        kind: 'turn',
        turnId: opts.turnId,
        state: opts.state,
        ...(opts.outcome ? { outcome: opts.outcome } : {}),
        userItemId: agentJournalSubmissionKey(opts.userMessageId)
      }
    } as unknown as AgentJournalRenderItem)
    turnItems = base
    for (const emit of completionListeners) {
      emit({
        type: 'completion',
        completion: {
          sessionId,
          turnId: opts.turnId,
          outcome: opts.outcome ?? 'success',
          completedAt: 1
        }
      })
    }
  }

  return { host, sendCalls, cancelCalls, persistedNotes, setTurnState }
}

describe('GeminiLiveVoiceRegistry', () => {
  it('refuses cleanly without a configured key and never puts the key in the WebSocket URL', async () => {
    const missingEvents: AgentSessionGeminiLiveEvent[] = []
    const missingRegistry = new GeminiLiveVoiceRegistry({
      readApiKey: async () => {
        throw new Error('not configured')
      }
    })
    const { host } = createFakeHost()
    missingRegistry.start({
      host,
      sessionId: 'session-1',
      callId: 'call-1',
      emit: (event) => missingEvents.push(event)
    })
    await flush()
    expect(missingEvents).toEqual([{ type: 'refused', reason: 'api-key-missing' }])

    const keychainEvents: AgentSessionGeminiLiveEvent[] = []
    const keychainRegistry = new GeminiLiveVoiceRegistry({
      readApiKey: async () => {
        throw new Error('Gemini Live requires a protected OS keychain')
      }
    })
    keychainRegistry.start({
      host,
      sessionId: 'session-1',
      callId: 'call-keychain',
      emit: (event) => keychainEvents.push(event)
    })
    await flush()
    expect(keychainEvents).toEqual([{ type: 'refused', reason: 'keychain-unavailable' }])

    let openedUrl = ''
    let openedHeaders: Record<string, string> = {}
    const socket = new FakeGeminiSocket()
    const okRegistry = new GeminiLiveVoiceRegistry({
      readApiKey: async () => 'fake-test-secret-token',
      createSocket: (url, headers) => {
        openedUrl = url
        openedHeaders = headers
        return socket
      }
    })
    const okEvents: AgentSessionGeminiLiveEvent[] = []
    const handle = okRegistry.start({
      host,
      sessionId: 'session-1',
      callId: 'call-2',
      emit: (event) => okEvents.push(event)
    })
    await flush()
    expect(openedUrl).not.toContain('fake-test-secret-token')
    expect(openedHeaders['x-goog-api-key']).toBe('fake-test-secret-token')
    expect(JSON.stringify(okEvents)).not.toContain('fake-test-secret-token')
    handle.stop()
  })

  it('delegates NON_BLOCKING work, surfaces approval without auto-approving, returns only that turn, rejects unknown tools, and deduplicates', async () => {
    const socket = new FakeGeminiSocket()
    const { host, sendCalls, setTurnState } = createFakeHost()
    const registry = new GeminiLiveVoiceRegistry({
      readApiKey: async () => 'test-key',
      createSocket: () => socket
    })
    const events: AgentSessionGeminiLiveEvent[] = []
    const handle = registry.start({
      host,
      sessionId: 'session-1',
      callId: 'call-1',
      emit: (event) => events.push(event)
    })
    await flush()
    socket.open()
    socket.receive({ setupComplete: {} })
    await flush()
    expect(events).toContainEqual({ type: 'ready', voice: 'Puck' })

    expect(JSON.stringify(socket.sent)).toContain('Previous root request')
    expect(JSON.stringify(socket.sent)).not.toContain('Private helper reply')

    // Unknown tool is refused immediately; no shell access is granted.
    socket.receive({
      toolCall: { functionCalls: [{ id: 'bad-1', name: 'run_shell', args: { cmd: 'example' } }] }
    })
    await flush()
    expect(sendCalls).toHaveLength(0)
    expect(socket.sent.at(-1)).toMatchObject({
      toolResponse: { functionResponses: [{ id: 'bad-1', name: 'run_shell' }] }
    })

    // Valid NON_BLOCKING delegation + duplicate callId check.
    socket.receive({
      toolCall: {
        functionCalls: [
          {
            id: 'del-1',
            name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
            args: { instruction: 'Run unit checks' }
          },
          {
            id: 'del-1',
            name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
            args: { instruction: 'Run unit checks' }
          }
        ]
      }
    })
    await flush()
    expect(sendCalls).toHaveLength(1)
    expect(JSON.stringify(socket.sent)).not.toContain('del-1')
    const delegatedMessageId = sendCalls[0].clientMessageId

    // Approval required stays in UI; no toolResponse yet.
    setTurnState({
      turnItemId: 'turn-item-1',
      turnId: 'turn-1',
      userMessageId: delegatedMessageId,
      state: 'running',
      prompt: { itemId: 'approval-1', kind: 'approval' }
    })
    await flush()
    expect(events).toContainEqual({
      type: 'delegation',
      callId: 'del-1',
      status: 'awaiting-approval'
    })

    // After user approves in UI and turn completes, only that turn's answer returns.
    setTurnState({
      turnItemId: 'turn-item-1',
      turnId: 'turn-1',
      userMessageId: delegatedMessageId,
      state: 'completed',
      outcome: 'success',
      assistantText: 'All 4 checks passed.'
    })
    await flush()
    expect(socket.sent.at(-1)).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: 'del-1',
            name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
            response: { status: 'completed', summary: 'All 4 checks passed.' },
            scheduling: 'WHEN_IDLE'
          }
        ]
      }
    })
    handle.stop()
  })

  it('cancels an in-flight delegated turn on toolCallCancellation and suppresses stale toolResponse', async () => {
    const socket = new FakeGeminiSocket()
    const { host, sendCalls, cancelCalls, setTurnState } = createFakeHost()
    const registry = new GeminiLiveVoiceRegistry({
      readApiKey: async () => 'test-key',
      createSocket: () => socket
    })
    const events: AgentSessionGeminiLiveEvent[] = []
    const handle = registry.start({
      host,
      sessionId: 'session-1',
      callId: 'call-1',
      emit: (event) => events.push(event)
    })
    await flush()
    socket.open()
    socket.receive({ setupComplete: {} })
    await flush()

    socket.receive({
      toolCall: {
        functionCalls: [
          {
            id: 'del-cancel',
            name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
            args: { instruction: 'Refactor' }
          }
        ]
      }
    })
    await flush()
    setTurnState({
      turnItemId: 'turn-item-2',
      turnId: 'turn-2',
      userMessageId: sendCalls[0].clientMessageId,
      state: 'running'
    })
    await flush()

    const sentBeforeCancel = socket.sent.length
    socket.receive({ toolCallCancellation: { ids: ['del-cancel'] } })
    await flush()
    expect(cancelCalls).toEqual([{ turnId: 'turn-2' }])
    expect(events).toContainEqual({ type: 'delegation', callId: 'del-cancel', status: 'cancelled' })

    // Even if the turn settles after cancellation, no stale toolResponse is sent.
    setTurnState({
      turnItemId: 'turn-item-2',
      turnId: 'turn-2',
      userMessageId: sendCalls[0].clientMessageId,
      state: 'completed',
      outcome: 'success',
      assistantText: 'Late answer'
    })
    await flush()
    expect(socket.sent).toHaveLength(sentBeforeCancel)
    handle.stop()
  })
})
