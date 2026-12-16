import assert from 'node:assert/strict'
import { describe, expect, it } from 'vitest'
import { dispatchClaudeTurn } from './claude-structured-dispatch'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  dropMcpAppModelContext,
  peekMcpAppModelContext,
  setMcpAppModelContext
} from '../../../native-chat/mcp-apps/mcp-app-model-context'

const OLD_CONTEXT = 'old-app-context-marker'
const NEW_CONTEXT = 'new-app-context-marker'

async function dispatchAfterDeferredEcho(updateContext: boolean) {
  const sessionId = `deferred-app-context-${updateContext}`
  const sent: Record<string, unknown>[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this stub supplies only the dispatch fields exercised here.
  const session = {
    commands: { commands: [] },
    connection: {
      send: async (message: Record<string, unknown>) => {
        sent.push(message)
        if (sent.length === 1) {
          const waiter = session.dispatchWaiters.find((item) => item.sentUuid === message.uuid)
          assert.ok(waiter)
          waiter.echoUuid = String(message.uuid)
          throw new Error('simulated write confirmation failure after exact echo')
        }
      }
    },
    providerSessionId: 'provider-session',
    dispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: [],
    replayContentFallbackBlocked: false
  } as unknown as ClaudeSession
  const input = (text: string) => ({
    sessionId,
    clientMessageId: text,
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text }]
    }
  })
  const contextCount = (message: Record<string, unknown> | undefined, marker: string) =>
    JSON.stringify(message?.message).split(marker).length - 1
  const setContext = (text: string) =>
    setMcpAppModelContext(sessionId, {
      itemId: 'app-item',
      server: 'test-server',
      tool: 'test-tool',
      text
    })

  dropMcpAppModelContext(sessionId)
  setContext(OLD_CONTEXT)
  try {
    const first = await dispatchClaudeTurn(session, input('first'))
    assert.equal(first.state, 'admitted')
    const pendingAfterFirst = peekMcpAppModelContext(sessionId) !== null
    if (updateContext) {
      setContext(NEW_CONTEXT)
    }
    const second = await dispatchClaudeTurn(session, input('second'))
    assert.equal(second.state, 'admitted')
    return {
      firstContextCount: contextCount(sent[0], OLD_CONTEXT),
      oldContextCount: contextCount(sent[1], OLD_CONTEXT),
      newContextCount: contextCount(sent[1], NEW_CONTEXT),
      pendingAfterFirst,
      pendingAfterSecond: peekMcpAppModelContext(sessionId) !== null
    }
  } finally {
    dropMcpAppModelContext(sessionId)
  }
}

describe('Claude dispatch app context delivery', () => {
  it('consumes an exactly echoed context after a write confirmation failure', async () => {
    expect(await dispatchAfterDeferredEcho(false)).toEqual({
      firstContextCount: 1,
      oldContextCount: 0,
      newContextCount: 0,
      pendingAfterFirst: false,
      pendingAfterSecond: false
    })
  })

  it('does not consume app context updated after the echoed read', async () => {
    expect(await dispatchAfterDeferredEcho(true)).toEqual({
      firstContextCount: 1,
      oldContextCount: 0,
      newContextCount: 1,
      pendingAfterFirst: false,
      pendingAfterSecond: false
    })
  })
})
