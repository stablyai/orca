import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalUnknownKind } from '../../../../../shared/agent-session/journal/agent-session-journal-approval-subject'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { StructuredAgentSessionSendMutation } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { formatBrowserAnnotationsAsMarkdown } from '../../../../../shared/browser/annotations/browser-annotation-output'
import type { BrowserPageAnnotation } from '../../../../../shared/browser/element-grab/browser-grab-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { personWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { syntheticGrabPayload } from '@/components/browser-pane/annotate/testing/synthetic-grab-payload.fixture'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  stopStructuredAgentSessionSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { getStructuredAgentSessionPendingSends } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-attempt'
import type { StructuredAgentSessionReadOwner } from '@/components/native-chat/session/structured/read/structured-agent-session-read-owner-contract'
import {
  adoptStructuredReadOwner,
  resetStructuredAgentSessionReadOwnersForTests,
  structuredReadOwnerKey
} from '@/components/native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import * as botHostRefresh from '@/lib/bot-host-refresh'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import {
  forgetHostStructuredAgents,
  loadHostStructuredAgents
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import {
  getStructuredAgentSessionStatusFeed,
  resetStructuredAgentSessionStatusFeedsForTests
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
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

function makeSubmittedReceipt(clientMessageId: string) {
  return {
    ok: true as const,
    replayed: false,
    fence: 1,
    cursor: { epoch: 'e1', sequence: 2 },
    value: {
      clientMessageId,
      submission: {
        clientMessageId,
        dispatchState: 'accepted' as const,
        submittedAt: 1
      }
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

function lastSend(): StructuredAgentSessionSendMutation {
  expect(sentPayloads.length).toBeGreaterThan(0)
  return sentPayloads.at(-1)!
}

function makeBrowserAnnotationPrompt(): string {
  const annotation: BrowserPageAnnotation = {
    id: 'ann-1',
    browserPageId: 'page-1',
    comment: 'Align the header button',
    intent: 'change',
    priority: 'important',
    createdAt: '2026-05-15T00:00:00.000Z',
    imagePaths: ['/tmp/orca-annotation-shot.png'],
    payload: { ...syntheticGrabPayload(), screenshot: null }
  }
  return formatBrowserAnnotationsAsMarkdown([annotation])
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

function makeStatusSummary(
  overrides: Partial<AgentSessionStatusSummary> = {}
): AgentSessionStatusSummary {
  return {
    sessionId: SESSION_ID,
    workspaceId: WORKTREE_ID,
    agent: 'codex',
    status: 'working',
    latestPrompt: '',
    updatedAt: 1,
    ...overrides
  }
}

function installReadOwner(
  sessionId: string,
  stateOverrides: Partial<ReturnType<StructuredAgentSessionReadOwner['getSnapshot']>['state']>,
  current = true
): void {
  const snapshot = {
    state: {
      epoch: 'e1',
      cursor: { epoch: 'e1', sequence: 1 },
      fence: 1,
      items: [],
      submissions: [],
      retainedOwnItemLimit: 100,
      retainedItemCap: 100,
      hasOlder: false,
      status: 'ready' as const,
      queuedMessages: null,
      ...stateOverrides
    },
    loadingOlder: false,
    olderHistoryGeneration: 0,
    initialHistoryAutoLoad: false,
    current
  }
  const owner: StructuredAgentSessionReadOwner = {
    trackSend: () => ({ issue: () => {}, settle: () => {} }),
    admit: async () => {},
    publishCreated: () => {},
    retain: () => () => {},
    activate: () => () => {},
    dispose: () => {},
    getSnapshot: () => snapshot,
    loadOlder: async () => 'exhausted',
    retainHistory: () => () => {},
    trimHistory: () => {},
    subscribe: () => () => {},
    subscribeCommandsChanged: () => () => {}
  }
  resetStructuredAgentSessionReadOwnersForTests()
  adoptStructuredReadOwner(structuredReadOwnerKey(sessionId, { kind: 'local' }), owner)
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

  it('queues with delivery queue-if-active when Queue follow-ups is on, and steers when off', async () => {
    recordSendsWith(makeQueuedReceipt)
    const prompt = makeBrowserAnnotationPrompt()

    const queued = await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt
    })
    expect(queued).toEqual({ status: 'sent' })
    expect(lastSend()).toMatchObject({
      delivery: 'queue-if-active',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: prompt }]
      }
    })

    setStoreChat(makeChatTab(), { nativeChatQueueFollowUps: false })
    recordSendsWith(makeSubmittedReceipt)

    const steered = await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Steer this turn'
    })
    expect(steered).toEqual({ status: 'sent' })
    expect(lastSend().delivery).toBeUndefined()
  })

  it('queues for registered steer-interrupt agents even with Queue follow-ups off, until live status reports inject', async () => {
    rpcMocks.runtimeCall.mockResolvedValueOnce({
      agents: [
        {
          agent: 'hermes',
          capabilities: {
            rewind: true,
            fork: 'portable',
            compact: false,
            threadGoal: false,
            contextUsage: true,
            imagePrompts: true,
            steering: 'queue',
            approvalEnforcement: 'orca'
          }
        }
      ]
    })
    await loadHostStructuredAgents(
      LOCAL_EXECUTION_HOST_ID,
      [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
      null
    )
    setStoreChat(makeChatTab({ agentSessionAgent: 'hermes' }), {
      nativeChatQueueFollowUps: false
    })
    recordSendsWith(makeQueuedReceipt)

    const queued = await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Queue before live steering confirms'
    })
    expect(queued).toEqual({ status: 'sent' })
    expect(lastSend().delivery).toBe('queue-if-active')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getSnapshot() returns the feed's live Map instance in tests without opening an IPC subscription.
    const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' }).getSnapshot() as Map<
      string,
      AgentSessionStatusSummary
    >
    feed.set(SESSION_ID, makeStatusSummary({ agent: 'hermes', steering: 'inject' }))

    const steered = await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Steer once live steering reports inject'
    })
    expect(steered).toEqual({ status: 'sent' })
    expect(lastSend().delivery).toBeUndefined()
  })

  it('honors live waiting command cards and unanswerable prompts, and ignores stale read snapshots', async () => {
    setStoreChat(makeChatTab(), { nativeChatQueueFollowUps: false })
    const commandCard: AgentSessionQueuedMessage = {
      messageId: 'cmd-1',
      position: 1,
      state: 'waiting',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/compact' }],
        command: { name: 'compact' }
      }
    }
    installReadOwner(SESSION_ID, { queuedMessages: [commandCard] }, true)
    recordSendsWith(makeQueuedReceipt)

    await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Wait behind compact'
    })
    expect(lastSend().delivery).toBe('queue-if-active')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests a branded unknown future approval subject kind tag.
    const futureSubjectKind = 'future-subject-kind' as AgentJournalUnknownKind
    const unanswerableApproval: AgentJournalRenderItem = {
      itemId: 'approval-1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'approval',
        title: 'Unknown newer approval',
        detail: null,
        subject: { kind: futureSubjectKind },
        options: [],
        resolution: {
          state: 'pending',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }
      }
    }

    setStoreChat(makeChatTab(), { nativeChatQueueFollowUps: true })
    installReadOwner(SESSION_ID, { items: [unanswerableApproval] }, true)
    await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Bypass queue for live unanswerable prompt'
    })
    expect(lastSend().delivery).toBeUndefined()

    // A stale/released snapshot must not disable Queue follow-ups.
    installReadOwner(SESSION_ID, { items: [unanswerableApproval] }, false)
    await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Queue when snapshot is stale'
    })
    expect(lastSend().delivery).toBe('queue-if-active')
  })

  it('uses botFollowUps for bot workspaces and teammate person workspaces, refreshing an unlisted bot host', async () => {
    const folderId = 'bot-home-1'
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
    vi.spyOn(botHostRefresh, 'refreshBotHost').mockImplementation(async () => {
      publishBots(
        [
          makeTestBot({
            id: 'bot-1',
            hostId: LOCAL_EXECUTION_HOST_ID,
            folderWorkspaceId: folderId,
            chatSessionId: SESSION_ID,
            agent: 'codex'
          })
        ],
        { threadReplies: false, webhooks: false },
        LOCAL_EXECUTION_HOST_ID
      )
    })
    recordSendsWith(makeSubmittedReceipt)

    const steered = await sendMessageToAgent({
      worktreeId: botWorktreeId,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Bot note while steer is configured'
    })
    expect(steered).toEqual({ status: 'sent' })
    expect(lastSend().delivery).toBeUndefined()

    const personWorktreeId = personWorkspaceKey({
      folderWorkspaceId: folderId,
      botId: 'bot-1',
      accountId: 'acct-1'
    })
    setStoreChat(makeChatTab({ worktreeId: personWorktreeId }), {
      nativeChatQueueFollowUps: false,
      botFollowUps: 'queue',
      botsEnabled: true
    })
    const queued = await sendMessageToAgent({
      worktreeId: personWorktreeId,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Teammate view note while bot queue is configured'
    })
    expect(queued).toEqual({ status: 'sent' })
    expect(lastSend().delivery).toBe('queue-if-active')
  })

  it('gates delivery on host capability across legacy, waking, unreachable, and closing remote chats', async () => {
    setLocalRuntimeCapabilitiesForTests([])
    recordSendsWith(makeSubmittedReceipt)

    await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Legacy local host'
    })
    expect(lastSend().delivery).toBeUndefined()

    // Disconnected remote host retains its last verified queuedMessages capability when waking.
    const remoteTab = makeChatTab({ executionHostId: `runtime:${REMOTE_ENV_ID}` })
    setStoreChat(remoteTab, { nativeChatQueueFollowUps: true })
    const verifiedStatus = makeRuntimeStatus()
    const statuses = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    statuses.set(
      REMOTE_ENV_ID,
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: REMOTE_ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 1_000,
        status: verifiedStatus,
        verification: 'unavailable',
        transport: 'disconnected'
      })
    )
    useAppStore.setState({ runtimeStatusByEnvironmentId: statuses })

    await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Waking remote host'
    })
    expect(lastSend().delivery).toBe('queue-if-active')

    // Cold unreachable remote host fails after one compatibility probe without issuing agentSession.send.
    useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
    clearRuntimeCompatibilityCache()
    sentPayloads.length = 0
    rpcMocks.compatible.mockClear()
    rpcMocks.compatible.mockRejectedValueOnce(new Error('timeout'))

    const unreachable = await sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Unreachable remote host'
    })
    expect(unreachable).toEqual({ status: 'not-writable', code: 'session-send-refused' })
    expect(sentPayloads).toEqual([])

    // Tab closing during a cold remote probe refuses without issuing agentSession.send.
    rpcMocks.compatible.mockClear()
    const probe = Promise.withResolvers<RuntimeStatus | null>()
    rpcMocks.compatible.mockReturnValueOnce(probe.promise)

    const sending = sendMessageToAgent({
      worktreeId: WORKTREE_ID,
      target: { kind: 'structured-session', sessionId: SESSION_ID },
      prompt: 'Closed before probe settles'
    })
    useAppStore.setState((state) => ({
      unifiedTabsByWorktree: {
        ...state.unifiedTabsByWorktree,
        [WORKTREE_ID]: []
      }
    }))
    probe.resolve(verifiedStatus)

    expect(await sending).toEqual({ status: 'not-writable', code: 'session-send-refused' })
    expect(sentPayloads).toEqual([])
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
