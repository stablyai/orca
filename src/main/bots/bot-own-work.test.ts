// Whose work the host names as someone else's for each reader (`bots.chats.own` `othersWork`), from the
// real stamps in a real orchestration database: Runs by `starter_person`, chats by acts-for.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import type { BotChatTreeDispatch } from '../../shared/bots/bot-chat-tree-model'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentWorkerWorkspace } from '../runtime/workspaces/process-listing/agent-workspace-set'
import type { BotChatTreeHost } from './bot-chat-tree-host'
import { readBotOwnWork } from './bot-own-chat-panes'
import { makeTestBot } from './bot.test-fixture'
import type { BotChatTreeChat } from '../../shared/bots/bot-chat-tree'
import { botChatOfPick, type BotChatPersonPick } from '../../shared/bots/bot-chat-people'
import { withBotChatPeople } from './team-share/bot-share-chats'
import type { Automation } from '../../shared/automations/automation-definition'
import { botOthersWorkScope, scopeBotActivityForStatus } from '../../shared/bots/bot-others-work'
import type { BotSessionActivityRow } from '../../shared/bots/bot-activity-model'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'

const BOT = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'home-1' })
const alice: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-alice',
  workspaceId: null,
  role: 'member'
}
const ALICE: BotHomeOf = { accountId: 'acct-alice' }

let directory: string
let db: OrchestrationDb
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'bot-own-work-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

/** A live Run's Dispatch, stamped for `starter` (undefined: from before stamping). */
function run(starter: string | undefined): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
  return db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `term-${task.id}`,
    creator: { kind: 'system', ...(starter ? { starter } : {}) },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
}

const chat = (chatId: string, whoseHome?: BotHomeOf) => ({
  chatId,
  paneKey: `pane-${chatId}`,
  origin: whoseHome ? ('home' as const) : ('side' as const),
  closed: false,
  ...(whoseHome ? { whoseHome } : {})
})

const live = (fields: Partial<BotChatTreeDispatch> & { id: string }): BotChatTreeDispatch => ({
  chatId: null,
  settled: false,
  failed: false,
  at: 0,
  worktreeId: null,
  ...fields
})

/** The host as the chats tree reads it: the agent's built base, and the worker workspaces its
 *  lineage names. Only what the read uses. */
function readWork(
  reader: BotHomeOf,
  base: { chats: ReturnType<typeof chat>[]; dispatches: BotChatTreeDispatch[] },
  workers: AgentWorkerWorkspace[] = [],
  automations: Automation[] = []
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake host carrying only what the read uses.
  const host = {
    sessionRecords: async () => ({ getRecord: () => undefined, listRecords: () => [] }),
    db: () => db,
    bots: () => [BOT],
    externalConversations: () => [],
    automations: () => automations,
    automationRuns: () => new Map(),
    chatTabs: async () => [],
    index: {
      base: () => ({
        chats: new Map(base.chats.map((entry) => [entry.chatId, entry])),
        sessionOfChat: new Map(),
        rootOf: (id: string) => id,
        placement: { dispatches: () => base.dispatches }
      })
    }
  } as unknown as BotChatTreeHost
  return readBotOwnWork(host, undefined, {
    reader,
    sources: {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      listAutomationRuns: () => [],
      showAutomation: () => {
        throw new Error('gone')
      },
      readAgentWorkerWorkspaces: async () => new Map([[BOT.id, workers]])
    }
  })
}

async function read(...args: Parameters<typeof readWork>) {
  return (await readWork(...args)).othersWork[BOT.id]
}

/** Two readers' chats and live Runs, stamped in the database as the host stamps them. */
function stampedBase() {
  db.recordBotConversationActsFor('chat-alice', { actsFor: [alice] })
  // Several people's chat names no one teammate: it runs in the owner's workspace, his.
  db.recordBotConversationActsFor('chat-both', { actsFor: [alice, { kind: 'owner' }] })
  return {
    chats: [
      chat('home-owner', 'owner'),
      chat('home-alice', ALICE),
      chat('chat-alice'),
      chat('chat-both'),
      chat('chat-legacy')
    ],
    dispatches: [
      // Started from the owner's chat for Alice: the Run's stamp wins over its chat's.
      live({ id: run('account:acct-alice'), chatId: 'home-owner', worktreeId: 'repo::/a' }),
      // From before stamping: the owner's.
      live({ id: run(undefined), chatId: 'chat-alice', worktreeId: 'repo::/legacy' }),
      // A paired server's own Dispatch has no row here: its chat says whose it is.
      live({
        id: 'remote-dispatch',
        chatId: 'chat-alice',
        worktreeId: 'repo::/remote',
        serverEnvironmentId: 'env-server',
        workerSessionId: 'worker-session'
      })
    ]
  }
}

it('names each reader the other person’s chats and live work, and the owner his unstamped work', async () => {
  const base = stampedBase()
  const owners = await read('owner', base)
  expect(owners?.chatIds).toEqual(['home-alice', 'chat-alice'])
  expect(owners?.paneKeys).toContain('pane-home-alice')
  expect(owners?.workspaces).toEqual([
    { key: 'worktree:repo::/a' },
    { key: 'worktree:repo::/remote', environmentId: 'env-server' }
  ])
  expect(owners?.paneKeys).toContain(chatPaneKey('worker-session'))

  const alices = await read(ALICE, base)
  expect(alices?.chatIds).toEqual(['home-owner', 'chat-both', 'chat-legacy'])
  expect(alices?.workspaces).toEqual([{ key: 'worktree:repo::/legacy' }])
})

it('links only the reader’s live worker panes when several people use one project', async () => {
  const worktreeId = 'repo::/shared'
  const base = {
    chats: [],
    dispatches: [
      live({ id: run('owner'), worktreeId, workerSessionId: 'mine' }),
      live({ id: run('account:acct-alice'), worktreeId, workerSessionId: 'hers' }),
      live({ id: run('owner'), worktreeId, workerSessionId: 'finished', settled: true })
    ]
  }
  expect((await readWork('owner', base)).workerPaneKeys?.[BOT.id]).toEqual([chatPaneKey('mine')])
  expect((await readWork(ALICE, base)).workerPaneKeys?.[BOT.id]).toEqual([chatPaneKey('hers')])
})

it('keeps a workspace someone else’s while only they work there, and the reader’s once they do too', async () => {
  const mine = live({ id: run('owner'), worktreeId: 'repo::/shared' })
  const hers = live({ id: run('account:acct-alice'), worktreeId: 'repo::/shared' })
  expect((await read('owner', { chats: [], dispatches: [hers] }))?.workspaces).toEqual([
    { key: 'worktree:repo::/shared' }
  ])
  expect((await read('owner', { chats: [], dispatches: [hers, mine] }))?.workspaces).toEqual([])
})

it('classes a workspace with no live Run by the Run that made it, unstamped as the owner’s', async () => {
  const made = (starter: string | undefined) => {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'made' })
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: `term-${task.id}`,
      creator: { kind: 'system', ...(starter ? { starter } : {}) },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    return task.id
  }
  const workers: AgentWorkerWorkspace[] = [
    { key: 'worktree:repo::/hers', taskId: made('account:acct-alice') },
    { key: 'worktree:repo::/old', taskId: made(undefined) },
    { key: 'worktree:repo::/no-task' }
  ]
  expect((await read('owner', { chats: [], dispatches: [] }, workers))?.workspaces).toEqual([
    { key: 'worktree:repo::/hers' }
  ])
  expect((await read(ALICE, { chats: [], dispatches: [] }, workers))?.workspaces).toEqual([
    { key: 'worktree:repo::/old' },
    { key: 'worktree:repo::/no-task' }
  ])
})

it('shows each reader, in Chats by default, exactly the chats and live workers their status counts', async () => {
  const base = stampedBase()
  const shared = {
    shares: [
      {
        kind: 'account' as const,
        shareId: 's',
        accountId: 'acct-alice',
        email: 'a@x.dev',
        name: 'Alice',
        addedAt: 1
      }
    ]
  }
  // The Chats tree's rows for the same work: each live Run as a worker under its chat.
  const rows: BotChatTreeChat[] = base.chats.map((entry) => {
    const running = base.dispatches
      .filter((dispatch) => dispatch.chatId === entry.chatId)
      .map((dispatch) => ({
        key: `worker:${dispatch.id}`,
        title: dispatch.id,
        state: 'running' as const,
        startedAt: 0,
        dispatchId: dispatch.id
      }))
    return {
      chatId: entry.chatId,
      title: entry.chatId,
      origin: entry.origin,
      live: 'idle',
      lastActiveAt: 0,
      unread: false,
      closed: false,
      running,
      runningTotal: running.length,
      finished: [],
      finishedTotal: 0,
      failedTotal: 0
    }
  })
  const work = {
    homes: new Map(
      base.chats.flatMap((entry) =>
        entry.whoseHome ? [[entry.chatId, entry.whoseHome] as const] : []
      )
    ),
    dispatches: new Map(
      base.chats.map((entry) => [
        entry.chatId,
        base.dispatches.flatMap((dispatch) =>
          dispatch.chatId === entry.chatId ? [dispatch.id] : []
        )
      ])
    )
  }
  const sources = {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    listAutomationRuns: () => [],
    showAutomation: () => {
      throw new Error('gone')
    }
  }
  const readers: [BotHomeOf, BotChatPersonPick][] = [
    ['owner', { kind: 'owner' }],
    [ALICE, { kind: 'person', person: { accountId: 'acct-alice', name: 'Alice' } }]
  ]
  for (const [reader, pick] of readers) {
    const others = await read(reader, base)
    const stamped = withBotChatPeople(sources, shared, { chats: rows }, reader, work).chats
    const ownChats = stamped
      // The chat's own person alone, without its workers'.
      .filter(
        (entry) => botChatOfPick(pick, { ...entry, running: [], workPeople: undefined }) !== null
      )
      .map((entry) => entry.chatId)
    const ownWorkers = stamped.flatMap(
      (entry) => botChatOfPick(pick, entry)?.running.map((worker) => worker.dispatchId) ?? []
    )
    expect(ownChats).toEqual(
      base.chats.map((entry) => entry.chatId).filter((id) => !others?.chatIds.includes(id))
    )
    expect(ownWorkers).toEqual(
      base.dispatches.map((entry) => entry.id).filter((id) => !others?.dispatchIds.includes(id))
    )
  }
})

it('keeps a chat in Mine for a worker of theirs the rows leave out, an older finished one', async () => {
  const shared = {
    shares: [
      {
        kind: 'account' as const,
        shareId: 's',
        accountId: 'acct-alice',
        email: 'a@x.dev',
        addedAt: 1
      }
    ]
  }
  const hers = run('account:acct-alice')
  // The owner's chat, sent with no finished rows: her Run finished before the two newest shown.
  const row: BotChatTreeChat = {
    chatId: 'chat-owner',
    title: 'chat-owner',
    origin: 'side',
    live: 'idle',
    lastActiveAt: 0,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 3,
    failedTotal: 0
  }
  const sources = {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    listAutomationRuns: () => [],
    showAutomation: () => {
      throw new Error('gone')
    }
  }
  const work = { homes: new Map(), dispatches: new Map([['chat-owner', [hers, run('owner')]]]) }
  const [stamped] = withBotChatPeople(sources, shared, { chats: [row] }, ALICE, work).chats
  const pick = { kind: 'person', person: { accountId: 'acct-alice', name: 'Alice' } } as const
  expect(botChatOfPick(pick, stamped!)?.chatId).toBe('chat-owner')
  expect(botChatOfPick({ kind: 'owner' }, stamped!)?.chatId).toBe('chat-owner')
})

it('counts chats asked through connectors, by unknown askers and automations as the owner’s on an unshared agent', async () => {
  const slackMember: BotRequestAsker = {
    kind: 'person',
    source: 'slack',
    userId: 'U-carol',
    workspaceId: 'T-1',
    role: 'member',
    placeKind: 'channel'
  }
  db.recordBotConversationActsFor('thread-slack', { actsFor: [slackMember] })
  db.recordBotConversationActsFor('thread-unknown', { actsFor: [{ kind: 'unknown' }] })
  db.recordBotConversationActsFor('thread-many', { actsFor: [slackMember, alice] })
  // A wait the Slack member's thread made: its runs post there.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the read uses.
  const automation = {
    id: 'auto-1',
    workspaceId: `folder:${BOT.folderWorkspaceId}`,
    bot: { botId: BOT.id, runsIn: 'chat', chat: { sessionId: 'thread-slack' } }
  } as unknown as Automation
  const ids = ['thread-slack', 'thread-unknown', 'thread-many', 'run-chat']
  const others = await read(
    'owner',
    { chats: ids.map((id) => chat(id)), dispatches: [] },
    [],
    [automation]
  )
  expect(others).toBeUndefined()

  const scope = botOthersWorkScope(others)
  const thread = (sessionId: string): BotSessionActivityRow => ({
    kind: 'thread',
    key: sessionId,
    title: sessionId,
    source: 'slack',
    dot: 'working',
    sessionId,
    at: 0
  })
  const runRow: BotSessionActivityRow = {
    kind: 'run',
    key: 'run-1',
    automationId: 'auto-1',
    automationName: 'wait',
    runId: 'run-1',
    status: 'dispatched',
    sessionId: 'run-chat',
    dot: 'working',
    at: 0
  }
  const inProgress = [...ids.slice(0, 3).map(thread), runRow]
  const counted = scopeBotActivityForStatus(
    { workers: [], inProgress },
    scope,
    LOCAL_EXECUTION_HOST_ID
  )
  // Working count and attention both read these rows and panes.
  expect(counted.inProgress).toHaveLength(4)
  expect(scope.hasPane('pane-thread-slack')).toBe(false)
})

it('counts a teammate’s chat and the worker they start under the owner’s chat only for them', async () => {
  db.recordBotConversationActsFor('chat-alice', { actsFor: [alice] })
  const hers = run('account:acct-alice')
  const base = {
    chats: [chat('chat-owner'), chat('chat-alice')],
    dispatches: [live({ id: hers, chatId: 'chat-owner', worktreeId: 'repo::/hers' })]
  }
  const owners = await read('owner', base)
  expect(owners?.chatIds).toEqual(['chat-alice'])
  expect(owners?.dispatchIds).toEqual([hers])
  const alices = await read(ALICE, base)
  expect(alices?.chatIds).toEqual(['chat-owner'])
  expect(alices?.dispatchIds).toEqual([])
})

it('counts its group room member chat as its own after one of its automations ran there', async () => {
  const room = testOrcaSessionId('bot-group-member-4d1f6c2a-0b8e-4f53-9a51-7c1b2d3e4f50')
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: room }))
  const record = agentSessionConversationView({
    ...base,
    conversationName: 'Launch room',
    location: { ...base.location, workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the read uses.
  const automation = {
    id: 'auto-room',
    name: 'Morning standup',
    workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId),
    bot: { botId: BOT.id, runsIn: 'chat', chat: { sessionId: room } }
  } as unknown as Automation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the read uses.
  const run = {
    id: 'run-room',
    automationId: automation.id,
    chatSessionId: room
  } as unknown as AutomationRun
  const host: BotChatTreeHost = {
    bots: () => [BOT],
    externalConversations: () => [],
    chatTabs: async () => [],
    statusRows: () => [],
    automations: () => [automation],
    automationRuns: () => new Map([[automation.id, [run]]]),
    recordedWorkers: async () => [],
    sessionRecords: async () => ({
      getRecord: (id) => (id === room ? record : null),
      listRecords: () => [record]
    }),
    db: () => db,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null }
  }
  expect((await readBotOwnWork(host)).chats[BOT.id]).toEqual([
    { paneKey: chatPaneKey(room), title: 'Launch room' }
  ])
})
