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
import { captureStructuredSessionSurface } from '../../../../agent-session/lifecycle/structured-agent-session-close'
import { closeCapturedStructuredSession } from '../../../../agent-session/lifecycle/structured-session-captured-close'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'
import { STRUCTURED_AGENT_SESSION_CLOSE_METHOD } from '../conversation/structured-agent-session-close-method'
import {
  dispatcher,
  hostCalls,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import { request } from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { STRUCTURED_AGENT_SESSION_STATUS_METHODS } from './structured-agent-session-status-stream'

const BOT_HOME_ID = 'bot-home'
const BOT_WORKSPACE = `folder:${BOT_HOME_ID}`
const NORMAL_WORKSPACE = 'repo::/worktree-1'
const BOT_SESSION = 'bot-side-chat'
const NORMAL_SESSION = 'normal-chat'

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

describe('agentSession.subscribeStatus keepRunningOnClose agrees with close paths', () => {
  it('marks only bot-home sessions with keepRunningOnClose and matches user-close behavior', async () => {
    const bot = makeTestBot({
      id: 'bot-1',
      folderWorkspaceId: BOT_HOME_ID,
      chatSessionId: 'bot-home-chat'
    })
    const bots = { list: () => [bot] }
    const host = hostStub()
    const byId = new Map<
      string,
      { sessionId: string; location: { workspaceId: string }; provider: 'claude' }
    >([
      [
        BOT_SESSION,
        { sessionId: BOT_SESSION, location: { workspaceId: BOT_WORKSPACE }, provider: 'claude' }
      ],
      [
        NORMAL_SESSION,
        {
          sessionId: NORMAL_SESSION,
          location: { workspaceId: NORMAL_WORKSPACE },
          provider: 'claude'
        }
      ]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runsForBot and status-stream filtering only read `location.workspaceId` and `provider` from the conversation view.
    host.deps.store.getConversation = vi.fn(
      (id: string) => byId.get(id) ?? null
    ) as unknown as typeof host.deps.store.getConversation
    const openTabs = new Map<string, string>([
      [BOT_SESSION, 'tab-bot'],
      [NORMAL_SESSION, 'tab-normal']
    ])
    hostCalls.getSessionTabId = vi.fn((id: string) => openTabs.get(id) ?? null)
    hostCalls.setSessionTabVisibility = vi.fn(async (id: string, visible: boolean) => {
      if (!visible) {
        openTabs.delete(id)
      }
    })

    const initialSessions = [
      makeSummary(BOT_SESSION, BOT_WORKSPACE),
      makeSummary(NORMAL_SESSION, NORMAL_WORKSPACE)
    ]
    const subscribers = new Set<StructuredAgentSessionStatusSubscriber>()
    hostCalls.subscribeStatus = vi.fn((subscriber: StructuredAgentSessionStatusSubscriber) => {
      subscribers.add(subscriber)
      subscriber.emit({ type: 'snapshot', sessions: initialSessions })
      return () => subscribers.delete(subscriber)
    })
    setStructuredAgentSessionHost(host)

    const rpc = dispatcher({ bots }, [
      ...STRUCTURED_AGENT_SESSION_STATUS_METHODS,
      STRUCTURED_AGENT_SESSION_CLOSE_METHOD
    ])

    for (const clientKind of [undefined, 'mobile', 'runtime'] as const) {
      const emitted: AgentSessionStatusEvent[] = []
      await rpc.dispatchStreaming(
        request('agentSession.subscribeStatus', null),
        (raw) => {
          const event = parseEmittedStatusEvent(raw)
          if (event) {
            emitted.push(event)
          }
        },
        {
          clientKind,
          ...(clientKind
            ? {
                clientCapabilities: [
                  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
                  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
                ]
              }
            : {}),
          connectionId: `conn-${clientKind ?? 'local'}`
        }
      )

      const snapshot = emitted.find(
        (e): e is Extract<AgentSessionStatusEvent, { type: 'snapshot' }> => e.type === 'snapshot'
      )
      expect(snapshot).toBeDefined()
      expect(snapshot?.sessions.find((s) => s.sessionId === BOT_SESSION)?.keepRunningOnClose).toBe(
        true
      )
      expect(
        snapshot?.sessions.find((s) => s.sessionId === NORMAL_SESSION)?.keepRunningOnClose
      ).toBeUndefined()

      emitted.length = 0
      for (const sub of subscribers) {
        sub.emit({ type: 'status', session: makeSummary(BOT_SESSION, BOT_WORKSPACE) })
        sub.emit({ type: 'status', session: makeSummary(NORMAL_SESSION, NORMAL_WORKSPACE) })
      }
      const botUpdate = emitted.find(
        (e): e is Extract<AgentSessionStatusEvent, { type: 'status' }> =>
          e.type === 'status' && e.session.sessionId === BOT_SESSION
      )
      const normalUpdate = emitted.find(
        (e): e is Extract<AgentSessionStatusEvent, { type: 'status' }> =>
          e.type === 'status' && e.session.sessionId === NORMAL_SESSION
      )
      expect(botUpdate?.session.keepRunningOnClose).toBe(true)
      expect(normalUpdate?.session.keepRunningOnClose).toBeUndefined()
    }

    // Both close paths match keepRunningOnClose: bot chat keeps running, non-bot chat stops.
    const closeRuntime: Parameters<typeof closeCapturedStructuredSession>[4] = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeCapturedStructuredSession only calls `runtime.bots.list()` through `runsForBot`.
      bots: bots as unknown as OrcaRuntimeService['bots'],
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      chatTabPersonOf: () => 'owner' as const,
      chatTabPeople: () => ['owner' as const],
      closeChatTabs: vi.fn(async () => ({ hostList: true }))
    }

    await closeCapturedStructuredSession(
      host,
      BOT_SESSION,
      'user-close',
      captureStructuredSessionSurface(host, BOT_SESSION, closeRuntime),
      closeRuntime
    )
    expect(hostCalls.close).not.toHaveBeenCalled()
    expect(hostCalls.setSessionTabVisibility).toHaveBeenCalledWith(
      BOT_SESSION,
      false,
      undefined,
      expect.objectContaining({ background: true })
    )

    await closeCapturedStructuredSession(
      host,
      NORMAL_SESSION,
      'user-close',
      captureStructuredSessionSurface(host, NORMAL_SESSION, closeRuntime),
      closeRuntime
    )
    expect(hostCalls.close).toHaveBeenCalledWith(NORMAL_SESSION, 'user-close')

    // Direct agentSession.close RPC follows the exact same rule.
    hostCalls.close.mockClear()
    const botReplies: string[] = []
    await rpc.dispatchStreaming(request('agentSession.close', { sessionId: BOT_SESSION }), (raw) =>
      botReplies.push(raw)
    )
    expect(JSON.parse(botReplies[0]!)).toMatchObject({ ok: true })
    expect(hostCalls.close).not.toHaveBeenCalled()

    const normalReplies: string[] = []
    await rpc.dispatchStreaming(
      request('agentSession.close', { sessionId: NORMAL_SESSION }),
      (raw) => normalReplies.push(raw)
    )
    expect(JSON.parse(normalReplies[0]!)).toMatchObject({ ok: true })
    expect(hostCalls.close).toHaveBeenCalledWith(NORMAL_SESSION, 'user-close')
  })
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
