import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage, JSONRPCRequest } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChildMessageNotSentError } from './child-stdio-mcp-transport'
import { SharedMcpChildPeer } from './shared-mcp-child-peer'
import { ForwardedRequests } from './shared-mcp-elicitation'

class ChildTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  refuse = false
  readonly written: JSONRPCMessage[] = []

  async start(): Promise<void> {}

  async close(): Promise<void> {
    this.onclose?.()
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.refuse) {
      throw new ChildMessageNotSentError()
    }
    this.written.push(message)
  }
}

function agentRequest(sessionId: string) {
  const extra = {
    sendRequest: vi.fn().mockResolvedValue({ action: 'cancel' }),
    sendNotification: vi.fn().mockResolvedValue(undefined)
  }
  const request = {
    session: { transport: { sessionId }, capabilities: () => ({ elicitation: {} }) },
    extra,
    signal: new AbortController().signal
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: track reads only the session id, capabilities, extra and signal.
  return { request: request as never, extra }
}

const toolCall: JSONRPCRequest = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'ask', arguments: {} }
}

const elicitation = {
  method: 'elicitation/create',
  params: {
    mode: 'form',
    message: 'Which one?',
    requestedSchema: { type: 'object', properties: {} }
  }
}

describe('ForwardedRequests with a child write refused before it was sent', () => {
  let peer: SharedMcpChildPeer

  afterEach(async () => {
    await peer.close()
  })

  async function connect(): Promise<ChildTransport> {
    peer = new SharedMcpChildPeer()
    const transport = new ChildTransport()
    await peer.connect(transport)
    return transport
  }

  function forward(forwarded: ForwardedRequests, request: ReturnType<typeof agentRequest>) {
    const reply = forwarded.track(request.request, (watch) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: passOn only sends requests and notifications through extra.
      peer.passOn(toolCall, request.extra as never, undefined, 60_000, watch)
    )
    reply.catch(() => {})
    return reply
  }

  it("leaves no mark of Orca's own request that never reached the child", async () => {
    const transport = await connect()
    const forwarded = new ForwardedRequests()

    transport.refuse = true
    await expect(
      forwarded.trackOwn((watch) => peer.ask({ method: 'resources/list' }, watch))
    ).rejects.toBeInstanceOf(ChildMessageNotSentError)

    transport.refuse = false
    const agent = agentRequest('a')
    forward(forwarded, agent)

    await expect(
      forwarded.relayElicitation(elicitation, new AbortController().signal, 1_000)
    ).resolves.toEqual({ action: 'cancel' })
    expect(agent.extra.sendRequest).toHaveBeenCalledOnce()
  })

  it("leaves no mark of an agent's request that never reached the child", async () => {
    const transport = await connect()
    const forwarded = new ForwardedRequests()

    transport.refuse = true
    await expect(forward(forwarded, agentRequest('a'))).rejects.toBeInstanceOf(
      ChildMessageNotSentError
    )

    transport.refuse = false
    const other = agentRequest('b')
    forward(forwarded, other)

    await expect(
      forwarded.relayElicitation(elicitation, new AbortController().signal, 1_000)
    ).resolves.toEqual({ action: 'cancel' })
    expect(other.extra.sendRequest).toHaveBeenCalledOnce()
  })
})
