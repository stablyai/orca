import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
// @vitest-environment happy-dom
import { vi, type Mock } from 'vitest'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import { CreateIntentParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { HostCreateSupport } from './structured-agent-session-host-admission'
import { useAppStore } from '../../../store/index'
import {
  forgetStructuredSessionSelection,
  registerStructuredSelectionCatalogStore
} from '../options/structured-agent-session-selection-controller'
import {
  deleteStructuredLaunchStateIfCurrent,
  structuredLaunchStates
} from './structured-agent-session-launch-state-store'
import {
  deleteStructuredAgentLaunchRecord,
  readStructuredAgentLaunchCancellationTombstoneSessionIds,
  readStructuredAgentLaunchRecords,
  retireStructuredAgentLaunchCancellationTombstonePersisted
} from './structured-agent-session-launch-persistence'
import { resetStructuredAgentSessionSendsForTests } from '../messaging/structured-delivery/structured-agent-session-message-sender'
import { resetStructuredAgentSessionReadOwnersForTests } from '../../../runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import { forgetHostModelCatalogSnapshots } from '../../../runtime/native-chat/model-catalogs/host-model-catalog-snapshots'

import { clearNativeChatComposerDraftsForTests as clearNativeChatDraftCacheForTests } from '../../../store/native-chat/drafts/native-chat-draft-reset'

type CreateMessageFixtureMocks = {
  rpc: Mock
  hostBusy: boolean
  tabs: Tab[]
  call: Mock<(target: unknown, method: string, params: unknown) => Promise<unknown>>
  supports: Mock<() => Promise<boolean>>
  supportsMode: Mock<() => Promise<boolean>>
  exactSupport: Mock<(target?: unknown, capability?: string) => Promise<boolean>>
  admit: Mock<() => Promise<HostCreateSupport>>
  inventory: Mock
  settings: Record<string, unknown>
  runtimeStatusByEnvironmentId: Map<
    string,
    { status: { capabilities: string[]; hostPlatform: string } }
  >
}

const mocks: CreateMessageFixtureMocks = vi.hoisted(() => {
  const settings: Record<string, unknown> = {}
  return {
    rpc: vi.fn(async () => ({})),
    hostBusy: false,
    tabs: [],
    call: vi.fn<(target: unknown, method: string, params: unknown) => Promise<unknown>>(),
    supports: vi.fn<() => Promise<boolean>>(),
    supportsMode: vi.fn<() => Promise<boolean>>(),
    exactSupport: vi.fn<(target?: unknown, capability?: string) => Promise<boolean>>(),
    admit: vi.fn<() => Promise<HostCreateSupport>>(),
    inventory: vi.fn(),
    settings,
    runtimeStatusByEnvironmentId: new Map()
  }
})
// This machine's host closes the chat's tab when asked.
vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.rpc
}))
vi.mock('../../../runtime/native-chat/status/structured-agent-session-status-feed', () => {
  const idle = { status: 'idle', hostExecutionPhase: 'idle' }
  const working = { status: 'working', hostExecutionPhase: 'idle' }
  const feed = {
    activate: () => () => {},
    subscribe: () => () => {},
    subscribeSession: () => () => {},
    getSnapshot: () => ({ get: () => (mocks.hostBusy ? working : idle) }),
    getSessionObservation: () => 'live'
  }
  return { getStructuredAgentSessionStatusFeed: () => feed }
})
vi.mock('../../../runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  supportsStructuredAgentSessionCreateOptionsMode: mocks.supportsMode,
  supportsStructuredAgentSessionCreateMessage: mocks.supports,
  structuredAgentSessionHostSupports: mocks.exactSupport,
  structuredAgentSessionHostCapabilityState: async (target: unknown, capability: string) =>
    (await mocks.exactSupport(target, capability)) ? 'supported' : 'unsupported'
}))
vi.mock('./structured-agent-session-host-admission', () => ({
  askHostCreateSupport: mocks.admit
}))
vi.mock('../../../runtime/native-chat/tab-inventory/structured-session-tab-inventory', () => ({
  readStructuredSessionTabInventory: mocks.inventory
}))
vi.mock('../../../store/index', () => {
  const getState = () => ({
    runtimeEnvironmentCatalogHydrated: true,
    settings: mocks.settings,
    unifiedTabsByWorktree: { 'workspace-1': mocks.tabs },
    agentStatusByPaneKey: acceptedAgentStatuses(Object.entries({})),
    runtimeStatusByEnvironmentId: mocks.runtimeStatusByEnvironmentId,
    groupsByWorktree: {},
    seedNativeChatLaunchDraft: vi.fn(),
    clearNativeChatLaunchDraft: vi.fn()
  })
  return {
    useAppStore: Object.assign(
      (selector: (state: ReturnType<typeof getState>) => unknown) => selector(getState()),
      { getState, subscribe: () => () => {} }
    )
  }
})
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('../../../runtime/native-chat/host-capabilities/structured-chat-host-permission', () => ({
  readStructuredChatHostPermissionVerdict: async () => ({ kind: 'allowed' })
}))

function resetLaunches(): void {
  for (const state of Array.from(structuredLaunchStates())) {
    forgetStructuredSessionSelection(state.intent.sessionId)
    deleteStructuredLaunchStateIfCurrent(state)
  }
  for (const { sessionId } of readStructuredAgentLaunchRecords()) {
    deleteStructuredAgentLaunchRecord(sessionId)
  }
  for (const sessionId of readStructuredAgentLaunchCancellationTombstoneSessionIds()) {
    retireStructuredAgentLaunchCancellationTombstonePersisted(sessionId)
  }
}

export function resetCreateMessageFixture() {
  const restore = registerStructuredSelectionCatalogStore({
    read: useAppStore.getState,
    subscribe: () => () => {}
  })
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.runtimeStatusByEnvironmentId.clear()
  mocks.hostBusy = false
  mocks.tabs = []
  localStorage.clear()
  resetLaunches()
  resetStructuredAgentSessionSendsForTests()
  resetStructuredAgentSessionReadOwnersForTests()
  clearNativeChatDraftCacheForTests()
  mocks.supports.mockResolvedValue(true)
  mocks.supportsMode.mockResolvedValue(true)
  mocks.exactSupport.mockResolvedValue(false)
  forgetHostModelCatalogSnapshots(target, undefined, { evictHost: true })
  mocks.admit.mockResolvedValue({ kind: 'admitted' })
  mocks.inventory.mockRejectedValue(new Error('an extra inventory read must not gate create'))
  return restore
}

export function cleanupCreateMessageFixture(restore?: () => void) {
  resetLaunches()
  restore?.()
  resetStructuredAgentSessionSendsForTests()
  resetStructuredAgentSessionReadOwnersForTests()
  vi.useRealTimers()
}

function deferred<T>() {
  return Promise.withResolvers<T>()
}
function createParams() {
  return CreateIntentParams.parse(
    mocks.call.mock.calls.find(([, method]) => method === 'agentSession.create')?.[2]
  )
}
function submission(clientMessageId: string): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: 'a'.repeat(64),
    dispatchState: 'pending',
    handoverRecorded: true,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: null
  }
}
function created(params = createParams()) {
  const rows = params.firstMessage ? [submission(params.firstMessage.clientMessageId)] : []
  const cursor = { epoch: 'epoch-1', sequence: rows.length }
  const page: AgentSessionHistoryPage = {
    sessionId: params.envelope.sessionId,
    epoch: cursor.epoch,
    fence: 1,
    direction: 'tail',
    items: [],
    removedItemIds: [],
    submissions: rows,
    window: { oldest: null, newest: null, nextCursor: cursor },
    liveCursor: cursor,
    hasOlder: false,
    hasNewer: false,
    latestTurn: null
  }
  return {
    ok: true,
    replayed: false,
    value: { sessionId: page.sessionId, fence: 1, page, unconfirmedClientMessageIds: [] }
  }
}
const target = { kind: 'local' } as const

export { mocks, deferred, submission, created, target }
