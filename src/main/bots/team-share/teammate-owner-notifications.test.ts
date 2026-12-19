// A shared agent's owner hears only their own work (plus non-teammate connector threads and legacy
// unstamped data): teammate chats, linked Slack teammate chats, live teammate workers, teammate
// items, and teammate-homed automations must not trigger host unread flags, turn-completion
// streams, phone pushes, phone icon badges, or OwnerNotices. Non-sharing users do zero DB reads,
// unchanged status renewals do zero ownership DB reads, and settled teammate terminals reused by
// the owner notify normally without hiding status from the owner window.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../../shared/bots/bot-acts-for'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { AgentTransitionDetector } from '../../agent-hooks/observations/agent-transition-detector'
import { ownerWindowShowsAgentPane } from '../../agent-hooks/window/owner-window-agent-status'
import { SortStampsProducer } from '../../runtime/sidebar-inputs/temporal/sort-stamps-producer'
import {
  countNeedsYouForBadge,
  WaitingPanesTracker
} from '../../runtime/push/needs-you-badge-count'
import { createStructuredAttentionMobileDelivery } from '../../runtime/agent-session/lifecycle/structured-agent-session-mobile-attention'
import { TerminalAgentPhonePush } from '../../runtime/push/notifications/terminal-agent-phone-push'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { MobileNotificationDispatchEvent } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import { STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS } from '../../runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-turn-completion-stream'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { BotItemsStore } from '../bot-items-store'
import { notifyBotItemQuestion } from '../bot-item-question-notice'
import {
  botRunNotLaunchedAlerts,
  botRunRefusalAlerts,
  notifyBotCouldNotFinish,
  type BotOwnerNoticeDeps
} from '../bot-could-not-finish'
import { BOT_FOLDER_MISSING } from '../../automations/bot-run-target'
import { makeTestBot } from '../bot.test-fixture'
import {
  isOwnerWork,
  isOwnerWorkPane,
  isOwnerWorkSession,
  workPersonOfAutomation,
  type WorkPersonSources
} from './work-person'

const NOW = 1_750_000_000_000
const BOT = makeTestBot({
  id: 'bot-shared-1',
  folderWorkspaceId: 'folder-shared-1',
  shares: [
    {
      kind: 'account',
      shareId: 'share-1',
      accountId: 'acct-teammate-1',
      email: 'teammate@example.com',
      addedAt: NOW,
      acceptedAt: NOW
    }
  ]
})
const HOME = folderWorkspaceKey(BOT.folderWorkspaceId)
const SHARED_WORKTREE = 'repo-shared::/tmp/shared-worktree'

const TEAMMATE_CHAT = '10000000-0000-4000-8000-000000000001'
const SLACK_TEAMMATE_CHAT = '10000000-0000-4000-8000-000000000002'
const OWNER_CHAT = '10000000-0000-4000-8000-000000000003'
const SLACK_GUEST_CHAT = '10000000-0000-4000-8000-000000000004'
const LEGACY_CHAT = '10000000-0000-4000-8000-000000000005'
const TEAMMATE_STRUCTURED_WORKER = '10000000-0000-4000-8000-000000000006'

const TEAMMATE_ASKER: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-teammate-1',
  workspaceId: null,
  role: 'member'
}
const SLACK_TEAMMATE_ASKER: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U-mate-1',
  workspaceId: 'T-org-1',
  role: 'member',
  viaAccount: 'acct-teammate-1'
}
const SLACK_GUEST_ASKER: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U-guest-1',
  workspaceId: 'T-org-1',
  role: 'member'
}

const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

let directory = ''
let db: OrchestrationDb
let itemsStore: BotItemsStore
let previousHost: StructuredAgentSessionHost | null = null

const sources: WorkPersonSources = {
  bots: { list: () => [BOT] },
  getOrchestrationDb: () => db,
  getExistingOrchestrationDb: () => db,
  listAutomationRuns: () => [],
  showAutomation: () => {
    throw new Error('not_found')
  }
}

function recordWorkerDispatch(
  handle: string,
  paneKey: string,
  starter: string | undefined,
  structuredSessionId?: string
): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'task' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: handle,
    assigneePaneKey: paneKey,
    creator: { kind: 'system', ...(starter ? { starter } : {}) },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  if (structuredSessionId) {
    db.createWorkerTerminalResourceStatement({
      dispatchId: dispatch.id,
      terminalHandle: handle,
      worktreeId: SHARED_WORKTREE,
      paneKey,
      processIncarnation: structuredWorkerProcessIncarnation(structuredSessionId),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      ownership: 'owned'
    })
  }
  return dispatch.id
}

function statusRow(
  paneKey: string,
  state: AgentStatusIpcPayload['state'],
  worktreeId = HOME,
  receivedAt = NOW
): AgentStatusIpcPayload {
  return {
    agentType: 'codex',
    state,
    prompt: '',
    paneKey,
    worktreeId,
    connectionId: null,
    receivedAt,
    stateStartedAt: receivedAt,
    structuredHost: 'owned'
  }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-shared-owner-notify-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  itemsStore = BotItemsStore.open(':memory:')
  previousHost = getStructuredAgentSessionHost()
  db.recordBotConversationActsFor(TEAMMATE_CHAT, { actsFor: [TEAMMATE_ASKER] })
  db.recordBotConversationActsFor(SLACK_TEAMMATE_CHAT, { actsFor: [SLACK_TEAMMATE_ASKER] })
  db.recordBotConversationActsFor(OWNER_CHAT, { actsFor: [...OWNER_ACTS_FOR] })
  db.recordBotConversationActsFor(SLACK_GUEST_CHAT, { actsFor: [SLACK_GUEST_ASKER] })
  recordWorkerDispatch(
    mintStructuredWorkerHandle(),
    mintStructuredWorkerPaneKey(TEAMMATE_STRUCTURED_WORKER),
    'account:acct-teammate-1',
    TEAMMATE_STRUCTURED_WORKER
  )
})

afterEach(() => {
  structuredWorkerIdentities.clear()
  setStructuredAgentSessionHost(previousHost)
  itemsStore.dispose()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

it('suppresses host isUnread and mobile Needs-you badge for teammate chats and workers while preserving owner, legacy, and non-teammate Slack threads', async () => {
  const folder = {
    id: BOT.folderWorkspaceId,
    name: BOT.name,
    folderPath: '/tmp/bot-home',
    projectGroupId: 'group-bots',
    connectionId: null,
    createdAt: NOW,
    isUnread: false
  }
  const rowsByPane = new Map<string, AgentStatusIpcPayload[]>()
  let onMutation:
    | ((m: { before: AgentStatusIpcPayload | null; after: AgentStatusIpcPayload | null }) => void)
    | null = null
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: () => NOW
  })
  detector.isOwnerWorkPane = (paneKey, worktreeId) => isOwnerWorkPane(sources, paneKey, worktreeId)
  const sortStamps = new SortStampsProducer({
    store: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SortStampsProducer only reads/updates this folder record.
      ({
        getFolderWorkspace: (id: string) => (id === folder.id ? folder : undefined),
        getFolderWorkspaces: () => [folder],
        updateFolderWorkspace: (_id: string, patch: Partial<typeof folder>) => {
          Object.assign(folder, patch)
          return folder
        },
        getWorktreeMeta: () => undefined
      }) as never,
    isWriteFenced: () => false,
    onClientEvent: () => () => {},
    isViewing: () => false,
    onStampsWritten: () => {},
    isHostListPane: (paneKey, worktreeId) => detector.isHostListPane(paneKey, worktreeId),
    now: () => NOW
  })
  sortStamps.attachAgentTransitions(detector)
  detector.attach({
    getStatusSnapshot: () => [...rowsByPane.values()].flat(),
    getStatusSnapshotForPane: (paneKey) => rowsByPane.get(paneKey) ?? [],
    subscribeStatusRowMutations: (listener) => {
      onMutation = listener
      return () => {
        onMutation = null
      }
    }
  })
  const emitRow = (row: AgentStatusIpcPayload) => {
    const before = rowsByPane.get(row.paneKey)?.at(-1) ?? null
    rowsByPane.set(row.paneKey, [row])
    onMutation?.({ before, after: row })
  }

  for (const sessionId of [TEAMMATE_CHAT, SLACK_TEAMMATE_CHAT, TEAMMATE_STRUCTURED_WORKER]) {
    const paneKey = chatPaneKey(sessionId)
    emitRow(statusRow(paneKey, 'working', HOME, NOW))
    emitRow(statusRow(paneKey, 'blocked', HOME, NOW + 10))
    emitRow(statusRow(paneKey, 'done', HOME, NOW + 20))
    expect(folder.isUnread).toBe(false)
  }
  emitRow(statusRow(chatPaneKey(TEAMMATE_CHAT), 'blocked', HOME, NOW + 30))
  expect(
    (
      await countNeedsYouForBadge(
        {
          getAgentStatusSnapshotFn: () => [...rowsByPane.values()].flat(),
          agentTransitions: detector
        },
        () => NOW + 30,
        { waitingPanes: new WaitingPanesTracker() }
      )
    ).count
  ).toBe(0)

  for (const [index, sessionId] of [OWNER_CHAT, LEGACY_CHAT, SLACK_GUEST_CHAT].entries()) {
    folder.isUnread = false
    const paneKey = chatPaneKey(sessionId)
    const t = NOW + 100 + index * 50
    emitRow(statusRow(paneKey, 'working', HOME, t))
    emitRow(statusRow(paneKey, 'done', HOME, t + 10))
    expect(folder.isUnread).toBe(true)
  }
  emitRow(statusRow(chatPaneKey(SLACK_GUEST_CHAT), 'blocked', HOME, NOW + 300))
  expect(
    (
      await countNeedsYouForBadge(
        {
          getAgentStatusSnapshotFn: () => [...rowsByPane.values()].flat(),
          agentTransitions: detector
        },
        () => NOW + 300,
        { waitingPanes: new WaitingPanesTracker() }
      )
    ).count
  ).toBe(1)
})

it('does zero ownership DB reads when no agent has an account share and skips ownership re-checks on unchanged status renewals', () => {
  const unsharedBot = makeTestBot({ id: 'bot-solo', folderWorkspaceId: 'folder-solo', shares: [] })
  const getExistingDb = vi.fn(() => db)
  const soloSources: WorkPersonSources = {
    ...sources,
    bots: { list: () => [unsharedBot] },
    getExistingOrchestrationDb: getExistingDb
  }
  const rowsByPane = new Map<string, AgentStatusIpcPayload[]>()
  let onMutation:
    | ((m: { before: AgentStatusIpcPayload | null; after: AgentStatusIpcPayload | null }) => void)
    | null = null
  const soloDetector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: () => NOW
  })
  soloDetector.isOwnerWorkPane = (paneKey, worktreeId) =>
    isOwnerWorkPane(soloSources, paneKey, worktreeId)
  soloDetector.attach({
    getStatusSnapshot: () => [...rowsByPane.values()].flat(),
    getStatusSnapshotForPane: (paneKey) => rowsByPane.get(paneKey) ?? [],
    subscribeStatusRowMutations: (listener) => {
      onMutation = listener
      return () => {
        onMutation = null
      }
    }
  })
  const emitSolo = (row: AgentStatusIpcPayload) => {
    const before = rowsByPane.get(row.paneKey)?.at(-1) ?? null
    rowsByPane.set(row.paneKey, [row])
    onMutation?.({ before, after: row })
  }
  const paneKey = chatPaneKey(TEAMMATE_CHAT)
  for (let i = 0; i < 20; i += 1) {
    emitSolo(statusRow(paneKey, 'working', HOME, NOW + i))
  }
  emitSolo(statusRow(paneKey, 'done', HOME, NOW + 100))
  expect(isOwnerWorkSession(soloSources, TEAMMATE_CHAT)).toBe(true)
  expect(isOwnerWorkPane(soloSources, paneKey, HOME)).toBe(true)
  expect(getExistingDb).not.toHaveBeenCalled()

  // With a shared agent, 20 unchanged renewals of a working pane evaluate ownership only once.
  const ownerCheck = vi.fn((pane: string, worktreeId: string | null | undefined) =>
    isOwnerWorkPane(sources, pane, worktreeId)
  )
  const sharedRows = new Map<string, AgentStatusIpcPayload[]>()
  let onSharedMutation:
    | ((m: { before: AgentStatusIpcPayload | null; after: AgentStatusIpcPayload | null }) => void)
    | null = null
  const sharedDetector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: () => NOW
  })
  sharedDetector.isOwnerWorkPane = ownerCheck
  sharedDetector.attach({
    getStatusSnapshot: () => [...sharedRows.values()].flat(),
    getStatusSnapshotForPane: (pane) => sharedRows.get(pane) ?? [],
    subscribeStatusRowMutations: (listener) => {
      onSharedMutation = listener
      return () => {
        onSharedMutation = null
      }
    }
  })
  const emitShared = (row: AgentStatusIpcPayload) => {
    const before = sharedRows.get(row.paneKey)?.at(-1) ?? null
    sharedRows.set(row.paneKey, [row])
    onSharedMutation?.({ before, after: row })
  }
  const removeShared = (pane: string) => {
    const before = sharedRows.get(pane)?.at(-1) ?? null
    sharedRows.delete(pane)
    onSharedMutation?.({ before, after: null })
  }
  for (let i = 0; i < 20; i += 1) {
    emitShared(statusRow(paneKey, 'working', HOME, NOW + i))
  }
  expect(ownerCheck).toHaveBeenCalledTimes(1)
  emitShared(statusRow(paneKey, 'done', HOME, NOW + 100))
  expect(ownerCheck).toHaveBeenCalledTimes(2)

  // Removing an owner terminal row still emits its departure to rest to host-list listeners
  // without re-evaluating the ownership predicate.
  const ownerTerminalPane = makePaneKey('tab-owner-term', '44444444-4444-4444-8444-444444444444')
  const hostListMoves: string[] = []
  sharedDetector.subscribeHostLists((change) => {
    if (change.kind === 'moved' && change.paneKey === ownerTerminalPane) {
      hostListMoves.push(`${change.from}->${change.to}`)
    }
  })
  const termRow: AgentStatusIpcPayload = {
    agentType: 'codex',
    state: 'working',
    prompt: '',
    paneKey: ownerTerminalPane,
    worktreeId: SHARED_WORKTREE,
    connectionId: null,
    receivedAt: NOW + 200,
    stateStartedAt: NOW + 200
  }
  emitShared(termRow)
  const callsAfterWorking = ownerCheck.mock.calls.length
  removeShared(ownerTerminalPane)
  expect(hostListMoves).toEqual(['rest->working', 'working->rest'])
  expect(ownerCheck).toHaveBeenCalledTimes(callsAfterWorking)
})

it('filters agentSession.subscribeTurnCompletions and structured mobile pushes by work-person ownership', async () => {
  type StreamEvent =
    | {
        type: 'completion'
        completion: {
          sessionId: string
          scope: AgentSessionExecutionLocation
          turnId: string
          outcome: 'success'
          completedAt: number
        }
      }
    | {
        type: 'prompt'
        prompt: {
          sessionId: string
          scope: AgentSessionExecutionLocation
          promptId: string
          raisedAt: number
        }
      }
  let hostEmit: ((event: StreamEvent) => void) | null = null
  const fakeHost = {
    deps: {
      store: {
        listConversations: () => [],
        listRecords: () => [],
        getConversation: () => undefined
      }
    },
    sessionAgent: () => 'codex',
    subscribeTurnCompletions: (sub: { emit: (event: StreamEvent) => void }) => {
      hostEmit = sub.emit
      return () => {
        hostEmit = null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only deps.store, sessionAgent, and subscribeTurnCompletions are read by the stream method.
  setStructuredAgentSessionHost(fakeHost as unknown as StructuredAgentSessionHost)

  const streamMethod = STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS.find(
    (m) => m.name === 'agentSession.subscribeTurnCompletions'
  )!
  const streamEmitted: string[] = []
  const ctx = {
    runtime: {
      ...sources,
      registerSubscriptionCleanup: () => {},
      cleanupSubscription: () => {}
    },
    clientCapabilities: ['structured-agent-session'],
    onClose: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invoke real streaming handler with minimal RpcContext stub.
  await (streamMethod as unknown as { handler: (...args: unknown[]) => Promise<void> }).handler(
    { includePrompts: true },
    ctx,
    (event: StreamEvent) => {
      streamEmitted.push(
        event.type === 'completion' ? event.completion.sessionId : event.prompt.sessionId
      )
    }
  )

  const pushed: MobileNotificationDispatchEvent[] = []
  const mobileDelivery = createStructuredAttentionMobileDelivery({
    readNotificationSettings: () => getDefaultSettings('/tmp/test').notifications,
    readWorkspaceLabels: () => ({ worktreeLabel: BOT.name }),
    isMuted: () => false,
    readOrchestration: () => undefined,
    isOwnerSession: (sessionId) => isOwnerWorkSession(sources, sessionId),
    dispatch: (event) => pushed.push(event),
    reconcile: () => {},
    now: () => NOW
  })

  for (const sessionId of [
    TEAMMATE_CHAT,
    SLACK_TEAMMATE_CHAT,
    TEAMMATE_STRUCTURED_WORKER,
    OWNER_CHAT,
    LEGACY_CHAT,
    SLACK_GUEST_CHAT
  ]) {
    const completion: StreamEvent = {
      type: 'completion',
      completion: {
        sessionId,
        scope: SCOPE,
        turnId: `turn-${sessionId}`,
        outcome: 'success',
        completedAt: NOW
      }
    }
    const prompt: StreamEvent = {
      type: 'prompt',
      prompt: { sessionId, scope: SCOPE, promptId: `prompt-${sessionId}`, raisedAt: NOW }
    }
    hostEmit!(completion)
    hostEmit!(prompt)
    mobileDelivery.deliver(completion, undefined)
    mobileDelivery.deliver(prompt, undefined)
  }

  expect(streamEmitted).toEqual([
    OWNER_CHAT,
    OWNER_CHAT,
    LEGACY_CHAT,
    LEGACY_CHAT,
    SLACK_GUEST_CHAT,
    SLACK_GUEST_CHAT
  ])
  expect(pushed.map((e) => e.paneKey)).toEqual([
    chatPaneKey(OWNER_CHAT),
    chatPaneKey(OWNER_CHAT),
    chatPaneKey(LEGACY_CHAT),
    chatPaneKey(LEGACY_CHAT),
    chatPaneKey(SLACK_GUEST_CHAT),
    chatPaneKey(SLACK_GUEST_CHAT)
  ])
})

it('gates alerts on a live teammate terminal worker without hiding its window status and restores alerts once settled for owner reuse', () => {
  const teammatePane = makePaneKey('tab-worker-mate', '11111111-1111-4111-8111-111111111111')
  const ownerPane = makePaneKey('tab-worker-owner', '22222222-2222-4222-8222-222222222222')
  const legacyPane = makePaneKey('tab-worker-legacy', '33333333-3333-4333-8333-333333333333')
  const teammateDispatchId = recordWorkerDispatch(
    'term-mate-1',
    teammatePane,
    'account:acct-teammate-1'
  )
  recordWorkerDispatch('term-owner-1', ownerPane, 'owner')
  recordWorkerDispatch('term-legacy-1', legacyPane, undefined)

  const runtime = {
    ...sources,
    ptyOfStatusPane: () => null,
    getTerminalHandleForPaneKey: (paneKey: string) =>
      paneKey === teammatePane
        ? 'term-mate-1'
        : paneKey === ownerPane
          ? 'term-owner-1'
          : paneKey === legacyPane
            ? 'term-legacy-1'
            : null
  }
  // Status remains visible to the owner's window; alerts are suppressed while the teammate dispatch is live.
  expect(
    ownerWindowShowsAgentPane(runtime, { paneKey: teammatePane, worktreeId: SHARED_WORKTREE })
  ).toBe(true)
  expect(isOwnerWorkPane(runtime, teammatePane, SHARED_WORKTREE)).toBe(false)
  expect(isOwnerWorkPane(runtime, ownerPane, SHARED_WORKTREE)).toBe(true)
  expect(isOwnerWorkPane(runtime, legacyPane, SHARED_WORKTREE)).toBe(true)

  // Once the teammate's dispatch settles, an owner reusing that terminal gets alerts again.
  db.completeDispatch(teammateDispatchId)
  expect(isOwnerWorkPane(runtime, teammatePane, SHARED_WORKTREE)).toBe(true)
})

function makeHookStore() {
  const rowsByPane = new Map<string, AgentStatusIpcPayload[]>()
  const listeners = new Set<
    (m: { before: AgentStatusIpcPayload | null; after: AgentStatusIpcPayload | null }) => void
  >()
  return {
    store: {
      getStatusSnapshot: () => [...rowsByPane.values()].flat(),
      getStatusSnapshotForPane: (paneKey: string) => rowsByPane.get(paneKey) ?? [],
      subscribeStatusFreshness: () => () => {},
      subscribeStatusRowMutations: (
        listener: (m: {
          before: AgentStatusIpcPayload | null
          after: AgentStatusIpcPayload | null
        }) => void
      ) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    },
    emitRow: (row: AgentStatusIpcPayload) => {
      const before = rowsByPane.get(row.paneKey)?.at(-1) ?? null
      rowsByPane.set(row.paneKey, [row])
      for (const listener of listeners) {
        listener({ before, after: row })
      }
    }
  }
}

const bellEvent = (ptyId: string, paneKey: string, seq: number): RuntimeClientEvent => ({
  type: 'terminalSideEffects',
  batch: {
    ptyId,
    paneKey,
    worktreeId: SHARED_WORKTREE,
    connectionId: null,
    seq,
    facts: [{ kind: 'bell' }]
  }
})

it('suppresses windowless terminal phone pushes for teammate lead-finish-while-working and bells while keeping owner pushes', () => {
  const teammatePane = makePaneKey('tab-push-mate', '55555555-5555-4555-8555-555555555555')
  const ownerPane = makePaneKey('tab-push-owner', '66666666-6666-4666-8666-666666666666')
  recordWorkerDispatch('term-push-mate', teammatePane, 'account:acct-teammate-1')
  const runtime: WorkPersonSources = {
    ...sources,
    getTerminalHandleForPaneKey: (paneKey: string) =>
      paneKey === teammatePane ? 'term-push-mate' : null
  }
  const hooks = makeHookStore()
  const clientEvents: { emit: ((event: RuntimeClientEvent) => void) | null } = { emit: null }
  const pushed: MobileNotificationDispatchEvent[] = []
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: () => NOW
  })
  detector.isOwnerWorkPane = (paneKey, worktreeId) => isOwnerWorkPane(runtime, paneKey, worktreeId)
  const phonePush = new TerminalAgentPhonePush({
    hasWindow: () => false,
    readNotificationSettings: () => getDefaultSettings('/tmp/test').notifications,
    readWorkspaceLabels: () => ({ worktreeLabel: 'Shared' }),
    isWorkspaceMuted: () => false,
    isHostListPane: detector.isHostListPane,
    readOrchestration: () => undefined,
    readTerminalTitle: () => null,
    readHookRow: (paneKey) => detector.latestRow(paneKey),
    dispatch: (event) => pushed.push(event),
    onClientEvent: (listener) => {
      clientEvents.emit = listener
      return () => {
        clientEvents.emit = null
      }
    },
    setTimer: (run) => {
      run()
      return { cancel: () => {} }
    },
    now: () => NOW
  })
  detector.subscribeHostLists((change) => phonePush.observe(change))
  detector.attach(hooks.store)
  const termWorking = (paneKey: string, turnCompletedAt?: number): AgentStatusIpcPayload => ({
    agentType: 'codex',
    state: 'working',
    prompt: '',
    paneKey,
    worktreeId: SHARED_WORKTREE,
    connectionId: null,
    receivedAt: NOW + (turnCompletedAt ? 10 : 0),
    stateStartedAt: NOW,
    ...(turnCompletedAt ? { turnCompletedAt } : {})
  })

  // Teammate pane: bell + lead finish while background work continues -> zero phone pushes.
  clientEvents.emit?.(bellEvent('pty-mate', teammatePane, 1))
  hooks.emitRow(termWorking(teammatePane))
  hooks.emitRow(termWorking(teammatePane, NOW + 10))
  expect(pushed).toEqual([])

  // Owner pane: bell + lead finish while background work continues -> both pushes delivered.
  clientEvents.emit?.(bellEvent('pty-owner', ownerPane, 2))
  hooks.emitRow(termWorking(ownerPane))
  hooks.emitRow(termWorking(ownerPane, NOW + 10))
  expect(pushed.map((e) => `${e.paneKey}:${e.source}`)).toEqual([
    `${ownerPane}:terminal-bell`,
    `${ownerPane}:agent-task-complete`
  ])
})

it('wires host-list and phone-push ownership gates on OrcaRuntimeService when sidebar inputs are off', () => {
  expect(ORCA_SIDEBAR_INPUTS_IS_MAIN).toBe(false)
  const runtime = new OrcaRuntimeService(null)
  runtime.attachWindow(HEADLESS_RUNTIME_WINDOW_ID)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([BOT])
  vi.spyOn(runtime, 'getExistingOrchestrationDb').mockReturnValue(db)
  const pushed: MobileNotificationDispatchEvent[] = []
  vi.spyOn(runtime['mobileNotifications'], 'dispatch').mockImplementation((event) => {
    if (event.type === 'notification') {
      pushed.push(event)
    }
  })
  const teammatePane = makePaneKey('tab-rt-mate', '77777777-7777-4777-8777-777777777777')
  const ownerPane = makePaneKey('tab-rt-owner', '88888888-8888-4888-8888-888888888888')
  recordWorkerDispatch('term-rt-mate', teammatePane, 'account:acct-teammate-1')
  vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockImplementation((paneKey) =>
    paneKey === teammatePane ? 'term-rt-mate' : null
  )
  const hooks = makeHookStore()
  const hostDonePanes: string[] = []
  const stopHost = runtime.agentTransitions.subscribeHostLists((change) => {
    if (change.kind === 'moved' && change.to === 'done') {
      hostDonePanes.push(change.paneKey)
    }
  })
  const detachStore = runtime.attachAgentStatusStore(hooks.store)
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  try {
    hooks.emitRow(statusRow(chatPaneKey(TEAMMATE_CHAT), 'working', HOME, NOW))
    hooks.emitRow(statusRow(chatPaneKey(TEAMMATE_CHAT), 'done', HOME, NOW + 10))
    runtime['emitClientEvent'](bellEvent('pty-rt-mate', teammatePane, 1))
    vi.advanceTimersByTime(5_000)
    expect(hostDonePanes).toEqual([])
    expect(pushed).toEqual([])

    hooks.emitRow(statusRow(chatPaneKey(OWNER_CHAT), 'working', HOME, NOW + 20))
    hooks.emitRow(statusRow(chatPaneKey(OWNER_CHAT), 'done', HOME, NOW + 30))
    runtime['emitClientEvent'](bellEvent('pty-rt-owner', ownerPane, 2))
    vi.advanceTimersByTime(5_000)
    expect(hostDonePanes).toEqual([chatPaneKey(OWNER_CHAT)])
    expect(pushed.map((e) => `${e.paneKey}:${e.source}`)).toEqual([`${ownerPane}:terminal-bell`])
  } finally {
    stopHost()
    detachStore()
    vi.useRealTimers()
  }
})

it('suppresses OwnerNotice for teammate-stamped items and teammate-homed automations while firing for owner, legacy, and Slack guest items', () => {
  const notices: string[] = []
  const deps: BotOwnerNoticeDeps = {
    notify: (notice) => notices.push(notice.id),
    isOwnerAutomation: (target) => isOwnerWork(workPersonOfAutomation(sources, target))
  }

  const ask = (title: string, actsForAccounts?: readonly string[] | null) => {
    const added = itemsStore.add(
      {
        ownerBotId: BOT.id,
        chatId: OWNER_CHAT,
        source: { kind: 'home', title: null },
        ...(actsForAccounts !== undefined ? { actsForAccounts } : {}),
        title,
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT.id, chatId: OWNER_CHAT }
    )
    const moved = itemsStore.set(
      added.uid,
      { status: 'needs_you', ask: { questions: [{ prompt: 'Approve?', options: [] }] } },
      { kind: 'bot', botId: BOT.id, chatId: OWNER_CHAT }
    )
    const record = itemsStore.get(added.uid)!
    const write = itemsStore.events(added.uid, 0, 20).filter((e) => e.id === moved.eventId)
    notifyBotItemQuestion(
      deps,
      BOT,
      {
        uid: record.uid,
        number: record.number,
        owner: { botId: BOT.id, name: BOT.name },
        title: record.title,
        description: null,
        doneMeans: null,
        status: 'needs_you',
        chat: { id: record.chatId, kind: 'home', title: null },
        madeBy: null,
        question: { eventId: String(moved.eventId), text: 'Approve?' },
        closeNote: null,
        wait: null,
        links: [],
        version: record.version,
        lastEventId: String(moved.eventId),
        othersLastEventId: String(moved.eventId),
        snoozedUntil: null,
        lastActivityAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
        closedAt: null
      },
      write,
      record.actsForAccounts
    )
  }

  ask('Teammate item', ['acct-teammate-1'])
  expect(notices).toEqual([])
  ask('Owner item', null)
  ask('Legacy unstamped item')
  expect(notices).toHaveLength(2)

  notices.length = 0
  const baseTarget = { botId: BOT.id, runsIn: 'chat' as const, resultsTo: 'chat' as const }
  const refusal = botRunRefusalAlerts(deps, () => [BOT])
  const notLaunched = botRunNotLaunchedAlerts(deps, () => [BOT])
  refusal(
    { name: 'Teammate job', bot: { ...baseTarget, home: 'acct-teammate-1' } },
    BOT_FOLDER_MISSING
  )
  notLaunched({
    name: 'Teammate chat job',
    bot: { ...baseTarget, chat: { sessionId: TEAMMATE_CHAT } }
  })
  notifyBotCouldNotFinish(
    deps,
    BOT,
    {
      name: 'Teammate slack job',
      bot: { ...baseTarget, chat: { sessionId: SLACK_TEAMMATE_CHAT } }
    },
    { title: 't', body: 'b' }
  )
  expect(notices).toEqual([])

  refusal({ name: 'Owner job', bot: baseTarget }, BOT_FOLDER_MISSING)
  notLaunched({
    name: 'Slack guest job',
    bot: { ...baseTarget, chat: { sessionId: SLACK_GUEST_CHAT } }
  })
  notifyBotCouldNotFinish(
    deps,
    BOT,
    { name: 'Legacy chat job', bot: { ...baseTarget, chat: { sessionId: LEGACY_CHAT } } },
    { title: 't', body: 'b' }
  )
  expect(notices).toHaveLength(3)
})
