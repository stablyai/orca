// Security & isolation for teammate turn-completion streams: a teammate receives completion and
// prompt edges only for their own chats/workers on the shared agent (never another teammate's,
// the owner's, legacy, non-teammate connector threads, or another shared agent's), and host
// workspace lists never leak the owner's `isUnread` flag to teammates.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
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
import { STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS } from '../../runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-turn-completion-stream'
import {
  denyRpcMethodForCaller,
  type BotShareCallerScope,
  type RpcCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import { refuseBotShareCall } from '../../runtime/rpc/dispatch/bot-share-call-admission'
import { withTeammateLists } from './teammate-workspace-lists'
import type { RpcContext, RpcMethod } from '../../runtime/rpc/core'
import { createNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'

const NOW = 1_760_000_000_000
const ALICE_ID = 'acct-teammate-a'
const BOB_ID = 'acct-teammate-b'

const BOT_ALPHA_FOLDER = 'folder-alpha'
const BOT_ALPHA_HOME = folderWorkspaceKey(BOT_ALPHA_FOLDER)
const BOT_ALPHA_WORKER_WT = 'repo-alpha::/work/alpha-worker'

const BOT_BETA_FOLDER = 'folder-beta'
const BOT_BETA_HOME = folderWorkspaceKey(BOT_BETA_FOLDER)

const BOT_ALPHA: Bot = {
  id: 'bot-alpha',
  name: 'Alpha Helper',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: BOT_ALPHA_FOLDER,
  folderWorkspaceId: BOT_ALPHA_FOLDER,
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'owner-home-alpha',
  createdAt: NOW,
  updatedAt: NOW,
  shares: [
    {
      kind: 'account',
      shareId: 'share-alpha-a',
      accountId: ALICE_ID,
      name: 'Alice',
      email: 'alice@example.test',
      addedAt: NOW,
      acceptedAt: NOW,
      homeSessionId: 'alice-home-alpha'
    },
    {
      kind: 'account',
      shareId: 'share-alpha-b',
      accountId: BOB_ID,
      name: 'Bob',
      email: 'bob@example.test',
      addedAt: NOW,
      acceptedAt: NOW,
      homeSessionId: 'bob-home-alpha'
    }
  ]
}

const BOT_BETA: Bot = {
  ...BOT_ALPHA,
  id: 'bot-beta',
  name: 'Beta Helper',
  folder: BOT_BETA_FOLDER,
  folderWorkspaceId: BOT_BETA_FOLDER,
  chatSessionId: 'owner-home-beta',
  shares: [
    {
      kind: 'account',
      shareId: 'share-beta-a',
      accountId: ALICE_ID,
      name: 'Alice',
      email: 'alice@example.test',
      addedAt: NOW,
      acceptedAt: NOW,
      homeSessionId: 'alice-home-beta'
    }
  ]
}

const SESSIONS = {
  aliceHome: { id: 'alice-home-alpha', workspaceId: BOT_ALPHA_HOME },
  aliceSide: { id: 'alice-side-alpha', workspaceId: BOT_ALPHA_HOME },
  aliceSlack: { id: 'alice-slack-alpha', workspaceId: BOT_ALPHA_HOME },
  aliceWorker: { id: 'alice-worker-alpha', workspaceId: BOT_ALPHA_WORKER_WT },
  bobHome: { id: 'bob-home-alpha', workspaceId: BOT_ALPHA_HOME },
  bobWorker: { id: 'bob-worker-alpha', workspaceId: BOT_ALPHA_WORKER_WT },
  ownerHome: { id: 'owner-home-alpha', workspaceId: BOT_ALPHA_HOME },
  ownerWorker: { id: 'owner-worker-alpha', workspaceId: BOT_ALPHA_WORKER_WT },
  legacy: { id: 'legacy-alpha', workspaceId: BOT_ALPHA_HOME },
  slackGuest: { id: 'slack-guest-alpha', workspaceId: BOT_ALPHA_HOME },
  aliceBetaHome: { id: 'alice-home-beta', workspaceId: BOT_BETA_HOME }
} as const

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

let dir = ''
let db: OrchestrationDb
let previousHost: StructuredAgentSessionHost | null = null

function recordWorkerDispatch(
  sessionId: string,
  starter: string | undefined,
  worktreeId = BOT_ALPHA_WORKER_WT
) {
  const handle = mintStructuredWorkerHandle()
  const paneKey = mintStructuredWorkerPaneKey(sessionId)
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'task' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: handle,
    assigneePaneKey: paneKey,
    creator: { kind: 'system', ...(starter ? { starter } : {}) },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  db.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    terminalHandle: handle,
    worktreeId,
    paneKey,
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    ownership: 'owned'
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-teammate-completions-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  previousHost = getStructuredAgentSessionHost()
  db.recordBotConversationActsFor(SESSIONS.aliceHome.id, {
    actsFor: [
      { kind: 'person', source: 'orca', userId: ALICE_ID, workspaceId: null, role: 'member' }
    ]
  })
  db.recordBotConversationActsFor(SESSIONS.aliceSide.id, {
    actsFor: [
      { kind: 'person', source: 'orca', userId: ALICE_ID, workspaceId: null, role: 'member' }
    ]
  })
  db.recordBotConversationActsFor(SESSIONS.aliceSlack.id, {
    actsFor: [
      {
        kind: 'person',
        source: 'slack',
        userId: 'U_ALICE',
        workspaceId: 'T_ORG',
        viaAccount: ALICE_ID,
        role: 'member'
      }
    ]
  })
  db.recordBotConversationActsFor(SESSIONS.bobHome.id, {
    actsFor: [{ kind: 'person', source: 'orca', userId: BOB_ID, workspaceId: null, role: 'member' }]
  })
  db.recordBotConversationActsFor(SESSIONS.ownerHome.id, { actsFor: [...OWNER_ACTS_FOR] })
  db.recordBotConversationActsFor(SESSIONS.slackGuest.id, {
    actsFor: [
      { kind: 'person', source: 'slack', userId: 'U_GUEST', workspaceId: 'T_ORG', role: 'member' }
    ]
  })
  db.recordBotConversationActsFor(SESSIONS.aliceBetaHome.id, {
    actsFor: [
      { kind: 'person', source: 'orca', userId: ALICE_ID, workspaceId: null, role: 'member' }
    ]
  })

  recordWorkerDispatch(SESSIONS.aliceWorker.id, `account:${ALICE_ID}`)
  recordWorkerDispatch(SESSIONS.bobWorker.id, `account:${BOB_ID}`)
  recordWorkerDispatch(SESSIONS.ownerWorker.id, 'owner')
})

afterEach(() => {
  structuredWorkerIdentities.clear()
  setStructuredAgentSessionHost(previousHost)
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function setupHost() {
  const subscribers = new Set<(event: StreamEvent) => void>()
  const workspaceBySession = new Map<string, string>(
    Object.values(SESSIONS).map((entry) => [entry.id, entry.workspaceId])
  )
  const fakeHost = {
    deps: {
      store: {
        listConversations: () => [],
        listRecords: () => [],
        getConversation: (sessionId: string) => {
          const workspaceId = workspaceBySession.get(sessionId)
          return workspaceId
            ? {
                sessionId,
                provider: 'codex',
                location: { executionHostId: LOCAL_EXECUTION_HOST_ID, workspaceId }
              }
            : undefined
        }
      }
    },
    sessionAgent: () => 'codex',
    subscribeTurnCompletions: (sub: { emit: (event: StreamEvent) => void }) => {
      subscribers.add(sub.emit)
      return () => {
        subscribers.delete(sub.emit)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only deps.store, sessionAgent, and subscribeTurnCompletions are read by the stream handler.
  setStructuredAgentSessionHost(fakeHost as unknown as StructuredAgentSessionHost)

  const clientEventListeners = new Set<(event: { type: string; repoId?: string }) => void>()
  let readAlphaWorkspaces = async () => ({
    homeKey: BOT_ALPHA_HOME,
    keys: new Set([BOT_ALPHA_HOME, worktreeWorkspaceKey(BOT_ALPHA_WORKER_WT)]),
    repoIds: new Set(['repo-alpha']),
    groupIds: new Set(['group-bots'])
  })

  const runtime = {
    bots: { list: () => [BOT_ALPHA, BOT_BETA] },
    getExistingOrchestrationDb: () => db,
    readAgentWorkspaceSet: async (botId: string) =>
      botId === BOT_ALPHA.id
        ? readAlphaWorkspaces()
        : {
            homeKey: BOT_BETA_HOME,
            keys: new Set([BOT_BETA_HOME]),
            repoIds: new Set<string>(),
            groupIds: new Set(['group-bots'])
          },
    onClientEvent: (listener: (event: { type: string; repoId?: string }) => void) => {
      clientEventListeners.add(listener)
      return () => {
        clientEventListeners.delete(listener)
      }
    },
    registerSubscriptionCleanup: () => {},
    cleanupSubscription: () => {}
  }

  const streamMethod = STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS.find(
    (m) => m.name === 'agentSession.subscribeTurnCompletions'
  )!

  async function subscribe(callerScope: RpcCallerScope) {
    const received: string[] = []
    const ctx = {
      runtime,
      callerScope,
      clientCapabilities: ['structured-agent-session'],
      onClose: () => () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invoke real streaming handler with minimal RpcContext stub.
    await (streamMethod as unknown as { handler: (...args: unknown[]) => Promise<void> }).handler(
      { includePrompts: true },
      ctx,
      (event: StreamEvent) => {
        received.push(
          `${event.type}:${event.type === 'completion' ? event.completion.sessionId : event.prompt.sessionId}`
        )
      }
    )
    return received
  }

  function broadcastAll() {
    for (const entry of Object.values(SESSIONS)) {
      const scope: AgentSessionExecutionLocation = {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: entry.workspaceId,
        workspaceKind: entry.workspaceId.startsWith('folder:') ? 'folder' : 'git-worktree'
      }
      const completion: StreamEvent = {
        type: 'completion',
        completion: {
          sessionId: entry.id,
          scope,
          turnId: `turn-${entry.id}`,
          outcome: 'success',
          completedAt: NOW
        }
      }
      const prompt: StreamEvent = {
        type: 'prompt',
        prompt: {
          sessionId: entry.id,
          scope,
          promptId: `prompt-${entry.id}`,
          raisedAt: NOW
        }
      }
      for (const emit of subscribers) {
        emit(completion)
        emit(prompt)
      }
    }
  }

  return {
    runtime,
    streamMethod,
    subscribe,
    broadcastAll,
    workspaceBySession,
    emitEvent: (event: StreamEvent) => {
      for (const emit of subscribers) {
        emit(event)
      }
    },
    emitClientEvent: (event: { type: string; repoId?: string }) => {
      for (const listener of clientEventListeners) {
        listener(event)
      }
    },
    setReadAlphaWorkspaces: (next: typeof readAlphaWorkspaces) => {
      readAlphaWorkspaces = next
    }
  }
}

describe('agentSession.subscribeTurnCompletions teammate isolation', () => {
  it('admits both workspace-tier and chats-only teammates on the real share guard', async () => {
    const { runtime, streamMethod } = setupHost()
    const workspaceScope: BotShareCallerScope = {
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: ALICE_ID,
      workspaceTier: true
    }
    const chatsOnlyScope: BotShareCallerScope = {
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: ALICE_ID
    }
    expect(
      denyRpcMethodForCaller(
        workspaceScope,
        streamMethod.name,
        streamMethod.permission,
        streamMethod.share
      )
    ).toBeNull()
    expect(
      denyRpcMethodForCaller(
        chatsOnlyScope,
        streamMethod.name,
        streamMethod.permission,
        streamMethod.share
      )
    ).toBeNull()
    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refuseBotShareCall reads nothing beyond share kind for SHARE_SCOPED.
      refuseBotShareCall(runtime as never, chatsOnlyScope, streamMethod.share, {
        includePrompts: true
      })
    ).resolves.toBeNull()
  })

  it('sends teammate A only A’s own work on the shared agent; never B’s, owner’s, legacy, Slack guests, or another shared agent’s', async () => {
    const { subscribe, broadcastAll } = setupHost()
    const aliceWorkspace = await subscribe({
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: ALICE_ID,
      workspaceTier: true
    })
    const aliceChatsOnly = await subscribe({
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: ALICE_ID
    })
    const bobWorkspace = await subscribe({
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: BOB_ID,
      workspaceTier: true
    })
    const owner = await subscribe({ kind: 'owner' })
    const ownerViewingAlice = await subscribe({
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: ALICE_ID,
      workspaceTier: true,
      viewedBy: 'owner'
    })
    const aliceViewingOwner = await subscribe({
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: ALICE_ID,
      workspaceTier: true,
      viewsOwnerList: true
    })

    broadcastAll()

    // Workspace-tier Alice gets her own Home, side, viaAccount Slack, and alpha worker — nothing else.
    expect(aliceWorkspace).toEqual([
      `completion:${SESSIONS.aliceHome.id}`,
      `prompt:${SESSIONS.aliceHome.id}`,
      `completion:${SESSIONS.aliceSide.id}`,
      `prompt:${SESSIONS.aliceSide.id}`,
      `completion:${SESSIONS.aliceSlack.id}`,
      `prompt:${SESSIONS.aliceSlack.id}`,
      `completion:${SESSIONS.aliceWorker.id}`,
      `prompt:${SESSIONS.aliceWorker.id}`
    ])

    // Chats-only Alice gets her own Home, side, and viaAccount Slack chats on alpha — no worker worktree, no others.
    expect(aliceChatsOnly).toEqual([
      `completion:${SESSIONS.aliceHome.id}`,
      `prompt:${SESSIONS.aliceHome.id}`,
      `completion:${SESSIONS.aliceSide.id}`,
      `prompt:${SESSIONS.aliceSide.id}`,
      `completion:${SESSIONS.aliceSlack.id}`,
      `prompt:${SESSIONS.aliceSlack.id}`
    ])

    // Bob gets only Bob's own chat and worker — never Alice's or the owner's.
    expect(bobWorkspace).toEqual([
      `completion:${SESSIONS.bobHome.id}`,
      `prompt:${SESSIONS.bobHome.id}`,
      `completion:${SESSIONS.bobWorker.id}`,
      `prompt:${SESSIONS.bobWorker.id}`
    ])

    // Owner behavior from Part 1 is unaffected: owner chats, owner worker, legacy, Slack guest only.
    expect(owner).toEqual([
      `completion:${SESSIONS.ownerHome.id}`,
      `prompt:${SESSIONS.ownerHome.id}`,
      `completion:${SESSIONS.ownerWorker.id}`,
      `prompt:${SESSIONS.ownerWorker.id}`,
      `completion:${SESSIONS.legacy.id}`,
      `prompt:${SESSIONS.legacy.id}`,
      `completion:${SESSIONS.slackGuest.id}`,
      `prompt:${SESSIONS.slackGuest.id}`
    ])

    // Views of another person's workspace stay completely quiet.
    expect(ownerViewingAlice).toEqual([])
    expect(aliceViewingOwner).toEqual([])
  })

  it('waits for a pending workspace reread before judging a new worker prompt and still blocks other teammates', async () => {
    const { subscribe, workspaceBySession, emitEvent, emitClientEvent, setReadAlphaWorkspaces } =
      setupHost()
    const newWorkerWt = 'repo-alpha::/work/alpha-worker-2'
    const aliceNewWorker = 'sess-alice-worker-new'
    const bobNewWorker = 'sess-bob-worker-new'
    workspaceBySession.set(aliceNewWorker, newWorkerWt)
    workspaceBySession.set(bobNewWorker, newWorkerWt)
    recordWorkerDispatch(aliceNewWorker, `account:${ALICE_ID}`, newWorkerWt)
    recordWorkerDispatch(bobNewWorker, `account:${BOB_ID}`, newWorkerWt)

    const aliceWorkspace = await subscribe({
      kind: 'bot-share',
      botId: BOT_ALPHA.id,
      accountId: ALICE_ID,
      workspaceTier: true
    })

    // Hold the tracker reread open while the brand-new worker emits its first prompt.
    let finishReread!: () => void
    const rereadGate = new Promise<void>((resolve) => {
      finishReread = resolve
    })
    setReadAlphaWorkspaces(async () => {
      await rereadGate
      return {
        homeKey: BOT_ALPHA_HOME,
        keys: new Set([
          BOT_ALPHA_HOME,
          worktreeWorkspaceKey(BOT_ALPHA_WORKER_WT),
          worktreeWorkspaceKey(newWorkerWt)
        ]),
        repoIds: new Set(['repo-alpha']),
        groupIds: new Set(['group-bots'])
      }
    })
    emitClientEvent({ type: 'worktreesChanged', repoId: 'repo-alpha' })

    const scope: AgentSessionExecutionLocation = {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: newWorkerWt,
      workspaceKind: 'git-worktree'
    }
    // Emit Bob's prompt before Alice's: FIFO order proves Bob's was judged and blocked once Alice's arrives.
    emitEvent({
      type: 'prompt',
      prompt: { sessionId: bobNewWorker, scope, promptId: 'p-bob-new', raisedAt: NOW }
    })
    emitEvent({
      type: 'prompt',
      prompt: { sessionId: aliceNewWorker, scope, promptId: 'p-alice-new', raisedAt: NOW }
    })

    // Nothing emitted before the reread settles; unknown never leaks.
    expect(aliceWorkspace).toEqual([])

    finishReread()
    await vi.waitFor(() => expect(aliceWorkspace).toEqual([`prompt:${aliceNewWorker}`]))
  })

  it('strips the owner’s host isUnread flags from folderWorkspace.list and worktree.list for teammates', async () => {
    const { runtime } = setupHost()
    const rawFolderList: RpcMethod = {
      name: 'folderWorkspace.list',
      permission: 'workspace',
      share: 'not-shared',
      params: null,
      handler: async () => ({
        folderWorkspaces: [
          { id: BOT_ALPHA_FOLDER, isUnread: true },
          { id: 'unrelated-folder', isUnread: true }
        ]
      })
    }
    const rawWorktreeList: RpcMethod = {
      name: 'worktree.list',
      permission: 'workspace',
      share: 'not-shared',
      params: null,
      handler: async () => ({
        worktrees: [
          { id: BOT_ALPHA_WORKER_WT, isUnread: true },
          { id: 'unrelated-repo::/other', isUnread: true }
        ],
        totalCount: 2
      })
    }
    const folderListMethod = withTeammateLists(rawFolderList)
    const worktreeListMethod = withTeammateLists(rawWorktreeList)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: withTeammateLists reads only runtime and callerScope from RpcContext.
    const ctx = {
      runtime,
      callerScope: {
        kind: 'bot-share',
        botId: BOT_ALPHA.id,
        accountId: ALICE_ID,
        workspaceTier: true
      }
    } as unknown as RpcContext

    const folders = await folderListMethod.handler(undefined, ctx)
    expect(folders).toEqual({
      folderWorkspaces: [{ id: BOT_ALPHA_FOLDER, isUnread: false }]
    })
    const worktrees = await worktreeListMethod.handler(undefined, ctx)
    expect(worktrees).toEqual({
      worktrees: [{ id: BOT_ALPHA_WORKER_WT, isUnread: false }],
      totalCount: 1
    })
  })

  it('delivers teammate desktop banner, tray attention, and mobile forwarding via teammate settings', () => {
    const banners: { title: string; body: string }[] = []
    const tray: boolean[] = []
    const mobile: { desktopAllowed?: boolean; executionHost?: string; agentState?: string }[] = []
    const settings = {
      ...getDefaultSettings('/tmp/teammate').notifications,
      enabled: true,
      agentTaskComplete: false,
      agentNeedsInput: true
    }
    const service = createNotificationDeliveryService({
      readNotificationSettings: () => settings,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      isAppFocused: () => false,
      setTrayAttention: (attention) => tray.push(attention),
      isNotificationSupported: () => true,
      dispatchMobileNotification: (payload) => {
        if (payload.type === 'notification') {
          mobile.push(payload)
        }
      },
      readAuthorizationStatus: async () => 'authorized',
      recordDeliveryOutcome: () => {},
      deliverNative: (_request, options) => {
        banners.push({ title: options.title, body: options.body })
        return { delivered: true }
      },
      platform: 'linux',
      now: () => NOW
    })

    // Completion disabled by teammate's own settings -> suppressed on desktop and marked desktopAllowed: false for mobile.
    expect(
      service.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        worktreeId: BOT_ALPHA_HOME,
        worktreeLabel: BOT_ALPHA.name,
        executionHost: 'runtime:shared-bot-share-alpha-a',
        agentState: 'done',
        agentTurnOutcome: 'success',
        agentBotSession: true
      })
    ).toEqual({ delivered: false, reason: 'source-disabled' })
    expect(banners).toHaveLength(0)
    expect(tray).toEqual([true])
    expect(mobile).toHaveLength(1)
    expect(mobile[0]).toMatchObject({
      desktopAllowed: false,
      executionHost: 'runtime:shared-bot-share-alpha-a',
      agentState: 'done'
    })

    // Needs-input enabled by teammate's own settings -> banner delivered and forwarded for mobile push.
    expect(
      service.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        worktreeId: BOT_ALPHA_HOME,
        worktreeLabel: BOT_ALPHA.name,
        executionHost: 'runtime:shared-bot-share-alpha-a',
        agentState: 'blocked',
        agentBotSession: true
      })
    ).toEqual({ delivered: true })
    expect(banners).toHaveLength(1)
    expect(banners[0].title).toContain(BOT_ALPHA.name)
    expect(banners[0].title).toContain('needs input')
    expect(mobile).toHaveLength(2)
    expect(mobile[1].desktopAllowed).toBeUndefined()
    expect(mobile[1]).toMatchObject({
      executionHost: 'runtime:shared-bot-share-alpha-a',
      agentState: 'blocked'
    })
  })
})
