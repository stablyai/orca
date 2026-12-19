// A shared agent's owner hears only their own work (plus non-teammate connector threads and legacy
// unstamped data): teammate chats, linked Slack teammate chats, teammate workers, teammate-scoped
// items, and teammate-homed automations must not trigger host unread/Dock flags, turn-completion
// streams, phone pushes, phone icon badges, owner window hooks, or OwnerNotices.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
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
  workPersonOfAutomation
} from './work-person'

const NOW = 1_750_000_000_000
const BOT = makeTestBot({ id: 'bot-shared-1', folderWorkspaceId: 'folder-shared-1' })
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

const sources = {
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
): void {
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

it('suppresses host isUnread / Dock badge and mobile Needs-you badge for teammate chats and workers while preserving owner, legacy, and non-teammate Slack threads', async () => {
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
    isOwnerWorkPane: (paneKey, worktreeId) => isOwnerWorkPane(sources, paneKey, worktreeId),
    now: () => NOW
  })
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

  // Teammate Orca chat, linked Slack teammate chat, and teammate structured worker stay silent.
  for (const sessionId of [TEAMMATE_CHAT, SLACK_TEAMMATE_CHAT, TEAMMATE_STRUCTURED_WORKER]) {
    const paneKey = chatPaneKey(sessionId)
    emitRow(statusRow(paneKey, 'working', HOME, NOW))
    emitRow(statusRow(paneKey, 'blocked', HOME, NOW + 10))
    emitRow(statusRow(paneKey, 'done', HOME, NOW + 20))
    expect(folder.isUnread).toBe(false)
  }
  // Teammate chat in blocked state is excluded from mobile app icon Needs-you badge.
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

  // Owner chat, legacy unstamped chat, and non-teammate Slack thread all mark unread + badge.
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sessionAgent and subscribeTurnCompletions are read by the stream method.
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

it('blocks teammate terminal workers in shared worktrees from ownerWindowShowsAgentPane while keeping owner and legacy workers', () => {
  const teammatePane = makePaneKey('tab-worker-mate', '11111111-1111-4111-8111-111111111111')
  const ownerPane = makePaneKey('tab-worker-owner', '22222222-2222-4222-8222-222222222222')
  const legacyPane = makePaneKey('tab-worker-legacy', '33333333-3333-4333-8333-333333333333')
  recordWorkerDispatch('term-mate-1', teammatePane, 'account:acct-teammate-1')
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
  expect(
    ownerWindowShowsAgentPane(runtime, { paneKey: teammatePane, worktreeId: SHARED_WORKTREE })
  ).toBe(false)
  expect(
    ownerWindowShowsAgentPane(runtime, { paneKey: ownerPane, worktreeId: SHARED_WORKTREE })
  ).toBe(true)
  expect(
    ownerWindowShowsAgentPane(runtime, { paneKey: legacyPane, worktreeId: SHARED_WORKTREE })
  ).toBe(true)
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

  // Could-not-finish alerts for teammate-homed and teammate-chat automations are suppressed.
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

  // Owner and non-teammate Slack guest automations still alert.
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
