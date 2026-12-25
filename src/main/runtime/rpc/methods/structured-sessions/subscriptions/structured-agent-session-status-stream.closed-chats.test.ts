import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../../../shared/agent-session/agent-session-wire'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionStatusSubscriber } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-feed-deps'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'
import {
  dispatcher,
  hostCalls,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import { request } from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { STRUCTURED_AGENT_SESSION_STATUS_METHODS } from './structured-agent-session-status-stream'

const BOT_HOME_ID = 'bot-home'
const BOT_WORKSPACE = `folder:${BOT_HOME_ID}`

function makeSummary(sessionId: string, workspaceId: string): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId,
    agent: 'claude',
    status: 'working',
    hostExecutionOwned: true,
    hostExecutionPhase: 'ready',
    latestPrompt: 'Draft release notes',
    updatedAt: 1_000
  }
}

function parseEmittedStatusEvent(raw: string): AgentSessionStatusEvent | null {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || !('ok' in parsed) || parsed.ok !== true) {
    return null
  }
  if (!('result' in parsed) || typeof parsed.result !== 'object' || parsed.result === null) {
    return null
  }
  const result = parsed.result
  if (
    'type' in result &&
    (result.type === 'snapshot' || result.type === 'status' || result.type === 'closed-chats')
  ) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rpc streaming frames from agentSession.subscribeStatus carry AgentSessionStatusEvent in `result`.
    return result as AgentSessionStatusEvent
  }
  return null
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

describe('agentSession.subscribeStatus closed chats', () => {
  it('reach the owner’s desktops only, never a teammate, shared-bot or phone stream', async () => {
    const bot = makeTestBot({ id: 'bot-1', folderWorkspaceId: BOT_HOME_ID, chatSessionId: 'bot' })
    const bots = { list: () => [bot] }
    const host = hostStub()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stream scoping only reads `location.workspaceId` and `provider` from the conversation view.
    host.deps.store.getConversation = vi.fn(() => ({
      location: { workspaceId: BOT_WORKSPACE },
      provider: 'claude'
    })) as unknown as typeof host.deps.store.getConversation
    // A chat every scoped reader here can otherwise reach, so only the closed-list rule hides it.
    const closed = {
      sessionId: 'bot',
      workspaceId: BOT_WORKSPACE,
      agent: 'claude',
      createdAt: 1,
      closedAt: 2,
      prompt: 'Draft release notes'
    } as const
    hostCalls.subscribeStatus = vi.fn((subscriber: StructuredAgentSessionStatusSubscriber) => {
      subscriber.emit({
        type: 'snapshot',
        sessions: [makeSummary('bot', BOT_WORKSPACE)],
        closedChats: [closed]
      })
      subscriber.emit({ type: 'closed-chats', upsert: [closed], gone: ['other'] })
      return () => undefined
    })
    setStructuredAgentSessionHost(host)
    const rpc = dispatcher(
      {
        bots,
        readAgentWorkspaceSet: async () => ({
          keys: new Set([BOT_WORKSPACE]),
          repoIds: new Set<string>()
        }),
        onClientEvent: () => () => undefined
      },
      STRUCTURED_AGENT_SESSION_STATUS_METHODS
    )
    const received = async (
      connectionId: string,
      clientKind: 'mobile' | 'runtime',
      callerScope?: RpcCallerScope
    ) => {
      const events: AgentSessionStatusEvent[] = []
      await rpc.dispatchStreaming(
        request('agentSession.subscribeStatus', null),
        (raw) => {
          const event = parseEmittedStatusEvent(raw)
          if (event) {
            events.push(event)
          }
        },
        {
          clientKind,
          callerScope,
          connectionId,
          clientCapabilities: [
            STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
            CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
          ]
        }
      )
      return events
    }
    const teammate = { kind: 'bot-share', botId: 'bot-1', accountId: 'mate' } as const

    for (const events of [
      await received('phone', 'mobile'),
      await received('shared-bot', 'runtime', teammate),
      await received('teammate', 'runtime', { ...teammate, workspaceTier: true })
    ]) {
      expect(events).toMatchObject([{ type: 'snapshot', sessions: [{ sessionId: 'bot' }] }])
      expect(events[0]).not.toHaveProperty('closedChats')
    }
    expect(await received('desktop', 'runtime')).toMatchObject([
      { type: 'snapshot', closedChats: [closed] },
      { type: 'closed-chats', upsert: [closed], gone: ['other'] }
    ])
  })
})
