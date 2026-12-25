import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { StructuredAgentSessionSendMutation } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  stopStructuredAgentSessionSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { getStructuredAgentSessionPendingSends } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-attempt'
import { resetStructuredAgentSessionReadOwnersForTests } from '@/components/native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import * as botHostRefresh from '@/lib/bot-host-refresh'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { forgetHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { useAppStore } from '@/store/index'
import { sendMessageToAgent } from './agent-message-send'

const rpcMocks = vi.hoisted(() => ({
  call: vi.fn(),
  runtimeCall: vi.fn(),
  compatible: vi.fn(async (): Promise<RuntimeStatus | null> => null)
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: rpcMocks.call
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: rpcMocks.runtimeCall
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: rpcMocks.compatible
}))

const WORKTREE_ID = 'repo-1::/tmp/repo'
const SESSION_ID = 'session-codex-1'
const REMOTE_ENV_ID = 'env-remote-1'

const sentPayloads: StructuredAgentSessionSendMutation[] = []

function makeChatTab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: 'tab-chat-1',
    entityId: SESSION_ID,
    groupId: 'group-1',
    worktreeId: WORKTREE_ID,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    contentType: 'agent-session',
    label: 'Codex',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    agentSessionAgent: 'codex',
    ...overrides
  }
}

function makeQueuedReceipt(clientMessageId: string) {
  return {
    ok: true as const,
    replayed: false,
    fence: 1,
    cursor: { epoch: 'e1', sequence: 2 },
    value: {
      clientMessageId,
      queued: { messageId: clientMessageId, position: 1, state: 'waiting' as const }
    }
  }
}

function recordSendsWith(receiptFor: (clientOperationId: string) => unknown): void {
  rpcMocks.call.mockImplementation(
    async (_target, method: string, params: StructuredAgentSessionSendMutation) => {
      if (method === 'agentSession.send') {
        sentPayloads.push(params)
      }
      return receiptFor(params.envelope.clientOperationId)
    }
  )
}

function makeRuntimeStatus(
  capabilities: RuntimeStatus['capabilities'] = [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY]
): RuntimeStatus {
  return {
    runtimeId: 'rt-1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 1,
    liveLeafCount: 1,
    capabilities
  }
}

function setStoreChat(
  tab: Tab,
  settingsOverrides: Partial<NonNullable<ReturnType<typeof useAppStore.getState>['settings']>>
): void {
  const prev = useAppStore.getState()
  useAppStore.setState({
    unifiedTabsByWorktree: {
      ...prev.unifiedTabsByWorktree,
      [tab.worktreeId]: [tab]
    },
    settings: {
      ...prev.settings!,
      ...settingsOverrides
    }
  })
}

describe('sendMessageToAgent structured follow-up delivery', () => {
  const initialTabs = useAppStore.getState().unifiedTabsByWorktree
  const initialSettings = useAppStore.getState().settings
  const initialRuntimeStatuses = useAppStore.getState().runtimeStatusByEnvironmentId

  beforeEach(() => {
    vi.clearAllMocks()
    sentPayloads.length = 0
    resetStructuredAgentSessionSendsForTests()
    resetStructuredAgentSessionReadOwnersForTests()
    resetStructuredAgentSessionStatusFeedsForTests()
    useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
    forgetHostStructuredAgents([LOCAL_EXECUTION_HOST_ID])
    clearRuntimeCompatibilityCache()
    setLocalRuntimeCapabilitiesForTests([
      AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
      STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
    ])
    setBotHostListing(
      { hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }], updateNeeded: [] },
      undefined,
      true
    )
    publishBots([], { threadReplies: false, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    noteStructuredAgentSessionFence(SESSION_ID, 1)
    setStoreChat(makeChatTab(), {
      nativeChatQueueFollowUps: true,
      botFollowUps: 'steer',
      botsEnabled: true
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      unifiedTabsByWorktree: initialTabs,
      settings: initialSettings,
      runtimeStatusByEnvironmentId: initialRuntimeStatuses
    })
    setBotHostListing(
      { hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }], updateNeeded: [] },
      undefined,
      false
    )
    resetStructuredAgentSessionSendsForTests()
    resetStructuredAgentSessionReadOwnersForTests()
    resetStructuredAgentSessionStatusFeedsForTests()
    forgetHostStructuredAgents([LOCAL_EXECUTION_HOST_ID])
    clearRuntimeCompatibilityCache()
    setLocalRuntimeCapabilitiesForTests(null)
  })

  it('preserves FIFO send order when a composer message is sent during pending bot-list or capability lookups', async () => {
    const sentSummaries = () =>
      sentPayloads.map((payload) => ({
        text: payload.body.blocks[0]?.type === 'text' ? payload.body.blocks[0].text : null,
        delivery: payload.delivery
      }))

    // Pending bot-host listing on an open folder chat (notes arrive first and still honor botFollowUps).
    const folderId = 'bot-home-order-1'
    const botWorktreeId = folderWorkspaceKey(folderId)
    setStoreChat(makeChatTab({ worktreeId: botWorktreeId }), {
      nativeChatQueueFollowUps: true,
      botFollowUps: 'steer',
      botsEnabled: true
    })
    setBotHostListing({ hosts: [], updateNeeded: [] }, undefined, false)
    setBotHostListing(
      { hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }], updateNeeded: [] },
      undefined,
      true
    )
    const botRefresh = Promise.withResolvers<void>()
    vi.spyOn(botHostRefresh, 'refreshBotHost').mockReturnValueOnce(botRefresh.promise)
    recordSendsWith(makeQueuedReceipt)

    const notesDuringBotRefresh = sendMessageToAgent({
      worktreeId: botWorktreeId,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Review notes before composer'
    })
    const composerAfterBotNote = sendStructuredAgentSessionMessage({
      sessionId: SESSION_ID,
      target: { kind: 'local' },
      text: 'Composer typed later',
      delivery: 'queue-if-active'
    })
    publishBots(
      [
        makeTestBot({
          id: 'bot-order-1',
          hostId: LOCAL_EXECUTION_HOST_ID,
          folderWorkspaceId: folderId,
          chatSessionId: SESSION_ID,
          agent: 'codex'
        })
      ],
      { threadReplies: false, webhooks: false },
      LOCAL_EXECUTION_HOST_ID
    )
    botRefresh.resolve()

    expect(await notesDuringBotRefresh).toEqual({ status: 'sent' })
    expect(await composerAfterBotNote!.outcome).toBe('recorded')
    expect(sentSummaries()).toEqual([
      { text: 'Review notes before composer', delivery: undefined },
      { text: 'Composer typed later', delivery: 'queue-if-active' }
    ])

    // Pending cold remote capability probe (notes arrive first with late-resolved queue-if-active).
    sentPayloads.length = 0
    const remoteTarget = { kind: 'environment', environmentId: REMOTE_ENV_ID } as const
    setStoreChat(makeChatTab({ executionHostId: `runtime:${REMOTE_ENV_ID}` }), {
      nativeChatQueueFollowUps: true
    })
    useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
    clearRuntimeCompatibilityCache()
    const probe = Promise.withResolvers<RuntimeStatus | null>()
    rpcMocks.compatible.mockReset()
    rpcMocks.compatible.mockReturnValueOnce(probe.promise)
    rpcMocks.compatible.mockResolvedValue(makeRuntimeStatus())

    const notesDuringProbe = sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Review notes during probe'
    })
    const composerAfterProbeNote = sendStructuredAgentSessionMessage({
      sessionId: SESSION_ID,
      target: remoteTarget,
      text: 'Composer during probe',
      delivery: 'queue-if-active'
    })
    probe.resolve(makeRuntimeStatus())

    expect(await notesDuringProbe).toEqual({ status: 'sent' })
    expect(await composerAfterProbeNote!.outcome).toBe('recorded')
    expect(sentSummaries()).toEqual([
      { text: 'Review notes during probe', delivery: 'queue-if-active' },
      { text: 'Composer during probe', delivery: 'queue-if-active' }
    ])
  })

  it('releases the reserved slot on lookup failure or stop so later composer sends never deadlock', async () => {
    const remoteTarget = { kind: 'environment', environmentId: REMOTE_ENV_ID } as const
    setStoreChat(makeChatTab({ executionHostId: `runtime:${REMOTE_ENV_ID}` }), {
      nativeChatQueueFollowUps: true
    })
    useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
    clearRuntimeCompatibilityCache()
    recordSendsWith(makeQueuedReceipt)

    const failedProbe = Promise.withResolvers<RuntimeStatus | null>()
    rpcMocks.compatible.mockReset()
    rpcMocks.compatible.mockReturnValueOnce(failedProbe.promise)
    rpcMocks.compatible.mockResolvedValue(makeRuntimeStatus())

    const failedNotes = sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Notes whose probe fails'
    })
    const composerAfterFailure = sendStructuredAgentSessionMessage({
      sessionId: SESSION_ID,
      target: remoteTarget,
      text: 'Composer after failed probe',
      delivery: 'queue-if-active'
    })
    failedProbe.reject(new Error('timeout'))

    expect(await failedNotes).toEqual({ status: 'not-writable', code: 'session-send-refused' })
    expect(await composerAfterFailure!.outcome).toBe('recorded')
    expect(
      sentPayloads.map((p) => (p.body.blocks[0]?.type === 'text' ? p.body.blocks[0].text : null))
    ).toEqual(['Composer after failed probe'])
    expect(getStructuredAgentSessionPendingSends(SESSION_ID)).toEqual([])

    sentPayloads.length = 0
    clearRuntimeCompatibilityCache()
    const hungProbe = Promise.withResolvers<RuntimeStatus | null>()
    rpcMocks.compatible.mockReset()
    rpcMocks.compatible.mockReturnValueOnce(hungProbe.promise)
    rpcMocks.compatible.mockResolvedValue(makeRuntimeStatus())

    const stoppedNotes = sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Notes stopped during probe'
    })
    stopStructuredAgentSessionSends(SESSION_ID)
    expect(await stoppedNotes).toEqual({ status: 'not-writable', code: 'session-send-refused' })

    hungProbe.resolve(makeRuntimeStatus())
    const composerAfterStop = sendStructuredAgentSessionMessage({
      sessionId: SESSION_ID,
      target: remoteTarget,
      text: 'Composer after stop',
      delivery: 'queue-if-active'
    })
    expect(await composerAfterStop!.outcome).toBe('recorded')
    expect(
      sentPayloads.map((p) => (p.body.blocks[0]?.type === 'text' ? p.body.blocks[0].text : null))
    ).toEqual(['Composer after stop'])
  })
})
