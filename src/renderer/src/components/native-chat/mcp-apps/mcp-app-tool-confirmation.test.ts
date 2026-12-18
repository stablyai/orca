import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionMcpAppCallToolResult } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import { MCP_APP_DOCUMENT_HANDSHAKE } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app-document'
import { attachMcpAppDocumentLink } from './mcp-app-document-link'
import { createMcpAppHost } from './mcp-app-host'
import { callMcpAppTool, type McpAppRow } from './mcp-app-requests'
import {
  createMcpAppToolConfirmationGate,
  MCP_APP_TOOL_DECLINED_ERROR,
  type McpAppToolConfirmationOutcome
} from './mcp-app-tool-confirmation'

const mockCallStructuredAgentSession = vi.fn<
  (
    target: unknown,
    method: string,
    params: {
      sessionId: string
      itemId: string
      name: string
      arguments: Record<string, unknown>
      confirmed?: true
    }
  ) => Promise<AgentSessionMcpAppCallToolResult>
>()

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (...args: Parameters<typeof mockCallStructuredAgentSession>) =>
    mockCallStructuredAgentSession(...args)
}))

const ROW: McpAppRow = {
  target: { kind: 'local' },
  sessionId: 'session-1',
  itemId: 'item-1'
}

function mountFrameHost(
  ask: (
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<McpAppToolConfirmationOutcome>,
  frameSignal?: AbortSignal
) {
  const replies: unknown[] = []
  const gate = createMcpAppToolConfirmationGate({ frameSignal, ask })
  const host = createMcpAppHost({
    appVersion: 'test',
    csp: undefined,
    post: (message) => replies.push(message),
    hostContext: vi.fn(),
    callTool: (name, args, signal) =>
      callMcpAppTool(
        ROW,
        name,
        args,
        (tool) => gate.confirm(name, tool, args, signal),
        () => gate.beforeCall(name, signal)
      ),
    readResource: vi.fn(),
    openLink: vi.fn(),
    onSizeChanged: vi.fn(),
    onRequestTeardown: vi.fn()
  })
  return {
    host,
    gate,
    replies,
    call: (id: number | string, name: string, args: Record<string, unknown> = {}) =>
      host.receive({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
    cancel: (requestId: number | string) =>
      host.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } })
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  mockCallStructuredAgentSession.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MCP App tool confirmation gate (#72747)', () => {
  it('suppresses repeated prompts and host RPCs after Cancel while preserving confirmation for unrelated tools', async () => {
    mockCallStructuredAgentSession.mockImplementation(async (_target, _method, params) => {
      if (params.name === 'status') {
        return { ok: true, value: { content: [{ type: 'text', text: 'ready' }] } }
      }
      if (!params.confirmed) {
        return { ok: false, message: 'Confirmation required.', confirm: { tool: params.name } }
      }
      return { ok: true, value: { content: [{ type: 'text', text: `ran:${params.name}` }] } }
    })

    const prompted: string[] = []
    const { host, replies, call } = mountFrameHost(async (tool) => {
      prompted.push(tool)
      return tool === 'preview_poll' ? 'declined' : 'approved'
    })

    // First preview_poll asks once and is cancelled.
    call(1, 'preview_poll', { sequence: 1 })
    await flushMicrotasks()
    expect(prompted).toEqual(['preview_poll'])
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(1)

    // Repeated polling retries are declined immediately without re-prompting or hitting the host again.
    call(2, 'preview_poll', { sequence: 2 })
    call(3, 'preview_poll', { sequence: 3 })
    await flushMicrotasks()
    expect(prompted).toEqual(['preview_poll'])
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(1)

    // Unrelated write tools still ask for confirmation and run once approved; read-only tools still run unasked.
    call(4, 'tap', { x: 10, y: 20 })
    call(5, 'status')
    await flushMicrotasks()
    expect(prompted).toEqual(['preview_poll', 'tap'])
    expect(replies).toEqual([
      { jsonrpc: '2.0', id: 1, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 2, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 3, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 5, result: { content: [{ type: 'text', text: 'ready' }] } },
      { jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: 'ran:tap' }] } }
    ])
    host.dispose()
  })

  it('serializes overlapping retries for the same tool so one Cancel settles all queued calls without stacking dialogs', async () => {
    mockCallStructuredAgentSession.mockImplementation(async (_target, _method, params) => {
      if (!params.confirmed) {
        return { ok: false, message: 'Confirmation required.', confirm: { tool: params.name } }
      }
      return { ok: true, value: { content: [{ type: 'text', text: 'ok' }] } }
    })

    const firstPrompt = Promise.withResolvers<McpAppToolConfirmationOutcome>()
    const ask = vi.fn<
      (
        tool: string,
        args: Record<string, unknown>,
        signal?: AbortSignal
      ) => Promise<McpAppToolConfirmationOutcome>
    >(() => firstPrompt.promise)

    const { host, replies, call } = mountFrameHost(ask)

    // Call 1 and call 2 both hit the host before call 1's prompt opens; call 3 arrives while the prompt is open.
    call(1, 'preview_poll', { sequence: 1 })
    call(2, 'preview_poll', { sequence: 2 })
    await flushMicrotasks()
    expect(ask).toHaveBeenCalledTimes(1)

    call(3, 'preview_poll', { sequence: 3 })
    await flushMicrotasks()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(2)

    // Cancelling the single open prompt declines all three overlapping requests with no follow-up dialogs.
    firstPrompt.resolve('declined')
    await flushMicrotasks()

    expect(ask).toHaveBeenCalledTimes(1)
    expect(replies).toEqual([
      { jsonrpc: '2.0', id: 1, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 2, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 3, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } }
    ])
    host.dispose()
  })

  it('still prompts a queued second call for its own arguments when the first call is approved', async () => {
    mockCallStructuredAgentSession.mockImplementation(async (_target, _method, params) => {
      if (!params.confirmed) {
        return { ok: false, message: 'Confirmation required.', confirm: { tool: params.name } }
      }
      return {
        ok: true,
        value: { content: [{ type: 'text', text: `seq:${String(params.arguments.sequence)}` }] }
      }
    })

    const prompts = [
      Promise.withResolvers<McpAppToolConfirmationOutcome>(),
      Promise.withResolvers<McpAppToolConfirmationOutcome>()
    ]
    const seenArgs: Record<string, unknown>[] = []
    const ask = vi.fn(
      (_tool: string, args: Record<string, unknown>): Promise<McpAppToolConfirmationOutcome> => {
        const index = seenArgs.length
        seenArgs.push(args)
        return prompts[index].promise
      }
    )

    const { host, replies, call } = mountFrameHost(ask)

    call(1, 'preview_poll', { sequence: 1 })
    await flushMicrotasks()
    call(2, 'preview_poll', { sequence: 2 })
    await flushMicrotasks()
    expect(ask).toHaveBeenCalledTimes(1)

    prompts[0].resolve('approved')
    await flushMicrotasks()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(seenArgs).toEqual([{ sequence: 1 }, { sequence: 2 }])

    prompts[1].resolve('approved')
    await flushMicrotasks()
    expect(replies).toEqual([
      { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'seq:1' }] } },
      { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'seq:2' }] } }
    ])
    host.dispose()
  })

  it('does not treat a cancelled/aborted prompt as a user decline and isolates declines per mounted frame', async () => {
    mockCallStructuredAgentSession.mockImplementation(async (_target, _method, params) => {
      if (!params.confirmed) {
        return { ok: false, message: 'Confirmation required.', confirm: { tool: params.name } }
      }
      return { ok: true, value: { content: [{ type: 'text', text: 'ran' }] } }
    })

    let calls = 0
    const first = mountFrameHost(async (_tool, _args, signal) => {
      calls += 1
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return 'aborted'
      }
      return 'declined'
    })

    // App cancels request 1 before the user decides; future calls must still prompt.
    first.call(1, 'preview_poll')
    await flushMicrotasks()
    first.cancel(1)
    await flushMicrotasks()
    expect(calls).toBe(1)

    first.call(2, 'preview_poll')
    await flushMicrotasks()
    expect(calls).toBe(2)

    // Subsequent retry in the same frame is suppressed after the real decline.
    first.call(3, 'preview_poll')
    await flushMicrotasks()
    expect(calls).toBe(2)
    first.host.dispose()

    // Reopening the app mounts a fresh frame that prompts again cleanly.
    const reopenedAsk = vi.fn<() => Promise<McpAppToolConfirmationOutcome>>(async () => 'approved')
    const reopened = mountFrameHost(reopenedAsk)
    reopened.call(1, 'preview_poll')
    await flushMicrotasks()
    expect(reopenedAsk).toHaveBeenCalledTimes(1)
    expect(reopened.replies).toEqual([
      { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran' }] } }
    ])
    reopened.host.dispose()
  })

  it('re-arms prompts after user interaction in the frame so explicit retries prompt again, and re-suppresses after another Cancel', async () => {
    mockCallStructuredAgentSession.mockImplementation(async (_target, _method, params) => {
      if (!params.confirmed) {
        return { ok: false, message: 'Confirmation required.', confirm: { tool: params.name } }
      }
      return {
        ok: true,
        value: { content: [{ type: 'text', text: `ran:${String(params.arguments.value)}` }] }
      }
    })

    const promptedArgs: Record<string, unknown>[] = []
    const outcomes: McpAppToolConfirmationOutcome[] = ['declined', 'declined', 'approved']
    const { host, gate, replies, call } = mountFrameHost(async (_tool, args) => {
      promptedArgs.push(args)
      return outcomes.shift() ?? 'declined'
    })

    // First attempt is cancelled; background retry without interaction is suppressed.
    call(1, 'save_item', { value: 'typo' })
    await flushMicrotasks()
    call(2, 'save_item', { value: 'typo' })
    await flushMicrotasks()
    expect(promptedArgs).toEqual([{ value: 'typo' }])
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(1)

    // User edits arguments and clicks retry inside the frame -> prompts again with updated args.
    gate.noteUserInteraction()
    call(3, 'save_item', { value: 'still-wrong' })
    await flushMicrotasks()
    expect(promptedArgs).toEqual([{ value: 'typo' }, { value: 'still-wrong' }])

    // Another Cancel suppresses automatic retries again until the next user interaction.
    call(4, 'save_item', { value: 'still-wrong' })
    await flushMicrotasks()
    expect(promptedArgs).toEqual([{ value: 'typo' }, { value: 'still-wrong' }])
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(2)

    // Next user interaction re-arms again; clicking Run succeeds.
    gate.noteUserInteraction()
    call(5, 'save_item', { value: 'fixed' })
    await flushMicrotasks()
    expect(promptedArgs).toEqual([{ value: 'typo' }, { value: 'still-wrong' }, { value: 'fixed' }])
    expect(replies).toEqual([
      { jsonrpc: '2.0', id: 1, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 2, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 3, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 4, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 5, result: { content: [{ type: 'text', text: 'ran:fixed' }] } }
    ])
    host.dispose()
  })

  it('processes document-link user interaction before delivering a synchronous tools/call from that interaction', async () => {
    mockCallStructuredAgentSession.mockImplementation(async (_target, _method, params) => {
      if (!params.confirmed) {
        return { ok: false, message: 'Confirmation required.', confirm: { tool: params.name } }
      }
      return { ok: true, value: { content: [{ type: 'text', text: 'retried' }] } }
    })

    const windowEvents = new EventTarget()
    const frameEvents = new EventTarget()
    const contentWindow = {} as Window
    vi.stubGlobal('window', {
      addEventListener: windowEvents.addEventListener.bind(windowEvents),
      removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
      location: { origin: 'https://orca.test' }
    })

    const frame = {
      contentWindow,
      addEventListener: frameEvents.addEventListener.bind(frameEvents),
      removeEventListener: frameEvents.removeEventListener.bind(frameEvents)
    } as unknown as HTMLIFrameElement

    const channel = new MessageChannel()
    const appPort = channel.port1
    const replies: unknown[] = []
    appPort.onmessage = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown>
      if ('alive' in data) {
        appPort.postMessage({ alive: data.alive })
      } else if ('message' in data) {
        replies.push(data.message)
      }
    }

    const decisions: McpAppToolConfirmationOutcome[] = ['declined', 'approved']
    const ask = vi.fn<() => Promise<McpAppToolConfirmationOutcome>>(
      async () => decisions.shift() ?? 'declined'
    )
    const gate = createMcpAppToolConfirmationGate({ ask })
    const link = attachMcpAppDocumentLink(
      frame,
      'proof-1',
      (data) => host.receive(data),
      vi.fn(),
      () => gate.noteUserInteraction()
    )
    const host = createMcpAppHost({
      appVersion: 'test',
      csp: undefined,
      post: link.post,
      hostContext: vi.fn(),
      callTool: (name, args, signal) =>
        callMcpAppTool(
          ROW,
          name,
          args,
          (tool) => gate.confirm(name, tool, args, signal),
          () => gate.beforeCall(name, signal)
        ),
      readResource: vi.fn(),
      openLink: vi.fn(),
      onSizeChanged: vi.fn(),
      onRequestTeardown: vi.fn()
    })

    const sendFromApp = (data: unknown, ports: MessagePort[] = []) => {
      const event = new Event('message') as MessageEvent
      Object.defineProperties(event, {
        source: { value: contentWindow },
        data: { value: data },
        ports: { value: ports }
      })
      windowEvents.dispatchEvent(event)
    }
    const waitForReplies = async (count: number) => {
      await vi.waitFor(() => {
        expect(replies).toHaveLength(count)
      })
    }

    // Complete document handshake.
    sendFromApp({ orca: MCP_APP_DOCUMENT_HANDSHAKE, proof: 'proof-1' }, [channel.port2])

    // First call is declined; background retry without interaction is suppressed.
    sendFromApp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'preview_poll' } })
    await waitForReplies(1)
    sendFromApp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'preview_poll' } })
    await waitForReplies(2)
    expect(ask).toHaveBeenCalledTimes(1)

    // Trusted user interaction posts `{ interaction: true }` immediately before the same event handler posts `tools/call`.
    appPort.postMessage({ interaction: true })
    sendFromApp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'preview_poll' } })
    await waitForReplies(3)

    expect(ask).toHaveBeenCalledTimes(2)
    expect(replies).toEqual([
      { jsonrpc: '2.0', id: 1, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 2, error: { code: -32000, message: MCP_APP_TOOL_DECLINED_ERROR } },
      { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'retried' }] } }
    ])

    appPort.close()
    host.dispose()
    link.dispose()
  })
})
