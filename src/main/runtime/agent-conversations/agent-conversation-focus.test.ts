import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import type { RpcContext } from '../rpc/core'
import { AgentConversationRefusal } from './agent-conversation-refusal'

const ROOT_ID = '11111111-1111-4111-8111-111111111111'
const CLEARED_ID = '22222222-2222-4222-8222-222222222222'
const TERMINAL_ID = '33333333-3333-4333-8333-333333333333'
const UNKNOWN_ID = '44444444-4444-4444-8444-444444444444'

function chatRecord(
  sessionId: string,
  overrides: Partial<AgentSessionConversationView> = {}
): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolution reads only identity, provider, location and clear lineage.
  return {
    sessionId,
    provider: 'claude',
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'git-worktree'
    },
    providerHandleChain: [],
    conversationCommand: null,
    ...overrides
  } as unknown as AgentSessionConversationView
}

function createStore(records: readonly AgentSessionConversationView[]) {
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  return {
    getConversation: (id: string) => byId.get(id) ?? null,
    listConversations: () => [...byId.values()],
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [...byId.keys()] })
  }
}

function createContext(options: {
  records?: readonly AgentSessionConversationView[]
  focusResult?: { focused: boolean; scrolledToMessage: boolean }
  clientKind?: RpcContext['clientKind']
  pluginAssertActive?: () => void
  beforeStoreResolve?: () => Promise<void>
}) {
  const store = createStore(options.records ?? [chatRecord(ROOT_ID)])
  const focusAgentChat = vi.fn<
    (
      target: unknown,
      focusOptions?: { isStillAllowed?: () => boolean }
    ) => Promise<{ focused: boolean; scrolledToMessage: boolean }>
  >(async () => options.focusResult ?? { focused: true, scrolledToMessage: false })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent.focus reads only openAgentSessionRecordStore, focusAgentChat, plugin.assertActive and clientKind.
  const ctx = {
    runtime: {
      openAgentSessionRecordStore: async () => {
        await options.beforeStoreResolve?.()
        return store
      },
      focusAgentChat
    },
    ...(options.pluginAssertActive
      ? { plugin: { key: 'acme.focus', name: 'Focus', assertActive: options.pluginAssertActive } }
      : {}),
    clientKind: options.clientKind,
    ...(options.clientKind
      ? {
          clientCapabilities: [
            STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
            CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
          ]
        }
      : {})
  } as unknown as RpcContext
  return { ctx, focusAgentChat }
}

const agentFocusMethod = AGENT_CONVERSATION_METHODS.find((m) => m.name === 'agent.focus')!

async function callAgentFocus(params: unknown, ctx: RpcContext) {
  const parsed = agentFocusMethod.params.parse(params)
  return agentFocusMethod.handler(parsed, ctx)
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

describe('agent.focus', () => {
  it('resolves orca_session_id addresses and follows /clear lineage to focus with messageId', async () => {
    const root = chatRecord(ROOT_ID, {
      conversationCommand: {
        command: 'clear',
        state: 'completed',
        phase: 'committed',
        operationId: 'op-clear-1',
        callerKey: 'caller-1',
        replacementSessionId: CLEARED_ID
      }
    })
    const successor = chatRecord(CLEARED_ID, {
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'wt-cleared',
        workspaceKind: 'git-worktree'
      }
    })
    const { ctx, focusAgentChat } = createContext({
      records: [root, successor],
      focusResult: { focused: true, scrolledToMessage: true }
    })

    const result = await callAgentFocus(
      { id: `orca_session_id:${ROOT_ID}`, messageId: 'msg-42', navigation: 'host' },
      ctx
    )

    expect(focusAgentChat).toHaveBeenCalledWith({
      worktreeId: 'wt-cleared',
      sessionId: CLEARED_ID,
      tabId: structuredAgentSessionTabId(CLEARED_ID),
      messageId: 'msg-42'
    })
    expect(result).toEqual({
      orcaSessionId: ROOT_ID,
      sessionId: CLEARED_ID,
      worktreeId: 'wt-cleared',
      focused: true,
      scrolledToMessage: true
    })
  })

  it('accepts a bare session UUID and gracefully degrades when the message is not found', async () => {
    const { ctx, focusAgentChat } = createContext({
      focusResult: { focused: true, scrolledToMessage: false }
    })

    const result = await callAgentFocus({ id: ROOT_ID, messageId: 'missing-msg' }, ctx)

    expect(focusAgentChat).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      sessionId: ROOT_ID,
      tabId: structuredAgentSessionTabId(ROOT_ID),
      messageId: 'missing-msg'
    })
    expect(result).toEqual({
      orcaSessionId: ROOT_ID,
      sessionId: ROOT_ID,
      worktreeId: 'wt-1',
      focused: true,
      scrolledToMessage: false
    })
  })

  it('does not steer the host window when navigation targets only the paired caller', async () => {
    const { ctx, focusAgentChat } = createContext({ clientKind: 'mobile' })

    const result = await callAgentFocus({ id: ROOT_ID, navigation: 'caller' }, ctx)

    expect(focusAgentChat).not.toHaveBeenCalled()
    expect(result).toEqual({
      orcaSessionId: ROOT_ID,
      sessionId: ROOT_ID,
      worktreeId: 'wt-1',
      focused: false,
      scrolledToMessage: false
    })
  })

  it('refuses terminal agents with agent_terminal_unsupported', async () => {
    vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)
    const { ctx, focusAgentChat } = createContext({ records: [] })

    await expect(callAgentFocus({ id: TERMINAL_ID }, ctx)).rejects.toMatchObject({
      name: AgentConversationRefusal.name,
      code: CODES.terminalUnsupported
    })
    expect(focusAgentChat).not.toHaveBeenCalled()
  })

  it('refuses terminal handles and unknown session IDs with typed codes', async () => {
    vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(false)
    vi.spyOn(agentHookServer, 'terminalAgentIdsOfProviderSession').mockResolvedValue([])
    const { ctx } = createContext({ records: [] })

    await expect(callAgentFocus({ id: 'term_abc123' }, ctx)).rejects.toMatchObject({
      code: CODES.terminalHandle
    })
    await expect(callAgentFocus({ id: UNKNOWN_ID }, ctx)).rejects.toMatchObject({
      code: CODES.unknown
    })
  })

  it('passes the host layout tab ID when present and falls back to legacy tab ID otherwise', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chatTabId reads getSessionTabId and record store lookup checks deps.store.
    setStructuredAgentSessionHost({
      deps: {},
      getSessionTabId: (id: string) =>
        id === ROOT_ID ? 'agent-chat-tab-v1-reopened' : `agent-session:${id}`
    } as never)
    const { ctx, focusAgentChat } = createContext({
      focusResult: { focused: true, scrolledToMessage: true }
    })

    await callAgentFocus({ id: ROOT_ID, messageId: 'msg-1' }, ctx)

    expect(focusAgentChat).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      sessionId: ROOT_ID,
      tabId: 'agent-chat-tab-v1-reopened',
      messageId: 'msg-1'
    })
  })

  it('rechecks plugin cancellation after resolving the conversation and before focusing desktop', async () => {
    let cancelled = false
    const gate = Promise.withResolvers<void>()
    const assertActive = vi.fn(() => {
      if (cancelled) {
        throw new Error('plugin_cancelled')
      }
    })
    const { ctx, focusAgentChat } = createContext({
      pluginAssertActive: assertActive,
      beforeStoreResolve: () => gate.promise
    })

    const pending = callAgentFocus({ id: ROOT_ID, navigation: 'host' }, ctx)
    cancelled = true
    gate.resolve()

    await expect(pending).rejects.toThrow('plugin_cancelled')
    expect(assertActive).toHaveBeenCalledOnce()
    expect(focusAgentChat).not.toHaveBeenCalled()
  })

  it('passes an isStillAllowed guard to focusAgentChat and throws when plugin cancels mid-focus', async () => {
    let cancelled = false
    const assertActive = vi.fn(() => {
      if (cancelled) {
        throw new Error('plugin_cancelled')
      }
    })
    const { ctx, focusAgentChat } = createContext({ pluginAssertActive: assertActive })
    let allowedBeforeCancel: boolean | undefined
    let allowedAfterCancel: boolean | undefined
    focusAgentChat.mockImplementationOnce(
      async (_target: unknown, options?: { isStillAllowed?: () => boolean }) => {
        allowedBeforeCancel = options?.isStillAllowed?.()
        cancelled = true
        allowedAfterCancel = options?.isStillAllowed?.()
        return { focused: false, scrolledToMessage: false }
      }
    )

    await expect(callAgentFocus({ id: ROOT_ID, navigation: 'host' }, ctx)).rejects.toThrow(
      'plugin_cancelled'
    )
    expect(allowedBeforeCancel).toBe(true)
    expect(allowedAfterCancel).toBe(false)
  })
})
