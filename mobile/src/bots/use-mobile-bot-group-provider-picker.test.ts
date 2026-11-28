import { describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { resolveMobileBotGroupProviderTarget } from './mobile-bot-group-provider-target'

function makeRoomClient(): {
  client: RpcClient
  sendRequest: ReturnType<typeof vi.fn>
} {
  const sendRequest = vi.fn().mockResolvedValue({ ok: true, result: { status: 'selected' } })
  const client: RpcClient = {
    sendRequest,
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    carriesRpcEnvelope: () => true,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { client, sendRequest }
}

describe('resolveMobileBotGroupProviderTarget', () => {
  it('routes a connected remote member to its relayed owning-host client and Home session', async () => {
    const { client: roomClient, sendRequest } = makeRoomClient()
    const remoteExecutionHostId = 'runtime:env-b' as const
    const relayed = rpcClientForExecutionHost(
      roomClient,
      [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY, AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY],
      remoteExecutionHostId
    )
    expect(relayed).not.toBeNull()

    const target = resolveMobileBotGroupProviderTarget({
      client: roomClient,
      selectProvider: true,
      selectedMember: undefined,
      selectedBot: undefined,
      selectedSessionAgent: undefined,
      readerAgent: undefined,
      remoteExecutionHostId,
      remoteClient: relayed,
      remoteCapabilities: [AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY],
      remoteBot: {
        id: 'bot-remote',
        chatSessionId: 'home-session-b',
        folderWorkspaceId: 'folder-b',
        agent: 'codex'
      }
    })

    expect(target).toEqual({
      client: relayed,
      sessionId: 'home-session-b',
      worktreeId: 'folder:folder-b',
      executionHost: 'runtime:env-b',
      hostCapabilities: [AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY],
      activeFallback: 'codex'
    })

    await target!.client.sendRequest('agentSession.selectProvider', {
      sessionId: target!.sessionId,
      agent: 'claude'
    })
    expect(sendRequest).toHaveBeenCalledWith(
      'agentSession.selectProvider',
      { sessionId: 'home-session-b', agent: 'claude' },
      { envelope: { executionHost: 'runtime:env-b' } }
    )
  })

  it('omits the picker when the remote host is offline, unrelayed, lacks capability, or has no Home session', () => {
    const { client: roomClient } = makeRoomClient()
    const remoteExecutionHostId = 'runtime:env-b' as const
    const relayed = rpcClientForExecutionHost(
      roomClient,
      [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
      remoteExecutionHostId
    )
    const liveRemoteBot = {
      id: 'bot-remote',
      chatSessionId: 'home-session-b',
      folderWorkspaceId: 'folder-b',
      agent: 'codex'
    }

    // Offline / unrelayed remote host
    expect(
      resolveMobileBotGroupProviderTarget({
        client: roomClient,
        selectProvider: true,
        selectedMember: undefined,
        selectedBot: undefined,
        selectedSessionAgent: undefined,
        readerAgent: undefined,
        remoteExecutionHostId,
        remoteClient: null,
        remoteCapabilities: [AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY],
        remoteBot: liveRemoteBot
      })
    ).toBeNull()

    // Owning host too old (missing selectProvider capability)
    expect(
      resolveMobileBotGroupProviderTarget({
        client: roomClient,
        selectProvider: true,
        selectedMember: undefined,
        selectedBot: undefined,
        selectedSessionAgent: undefined,
        readerAgent: undefined,
        remoteExecutionHostId,
        remoteClient: relayed,
        remoteCapabilities: [],
        remoteBot: liveRemoteBot
      })
    ).toBeNull()

    // Paired desktop cannot relay selectProvider
    expect(
      resolveMobileBotGroupProviderTarget({
        client: roomClient,
        selectProvider: false,
        selectedMember: undefined,
        selectedBot: undefined,
        selectedSessionAgent: undefined,
        readerAgent: undefined,
        remoteExecutionHostId,
        remoteClient: relayed,
        remoteCapabilities: [AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY],
        remoteBot: liveRemoteBot
      })
    ).toBeNull()

    // Remote bot has no live Home session yet
    expect(
      resolveMobileBotGroupProviderTarget({
        client: roomClient,
        selectProvider: true,
        selectedMember: undefined,
        selectedBot: undefined,
        selectedSessionAgent: undefined,
        readerAgent: undefined,
        remoteExecutionHostId,
        remoteClient: relayed,
        remoteCapabilities: [AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY],
        remoteBot: { ...liveRemoteBot, chatSessionId: null }
      })
    ).toBeNull()
  })
})
