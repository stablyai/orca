import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import type { BotShareDevice } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { makeTestBot } from '../core/bot.test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '#shared/remote-runtime/remote-runtime-client-capabilities'
import { withInMemorySessions } from '../../runtime/construction/test-context/in-memory-session-store-fixture'

// The owner's host: a shared bot whose home parents one worker worktree, and the owner's own repo,
// worktree and folder beside it.
const SHARED = makeTestBot({ id: 'bot-shared', folderWorkspaceId: 'home-shared' })
const HOME = 'folder:home-shared'
const WORKER = 'repo-agent::/work/agent-task'
const OWNERS = 'repo-owner::/work/owner-task'
// The owner's own worktree in the agent's repo: never a teammate's.
const OWNERS_IN_AGENT_REPO = 'repo-agent::/work/owner-in-agent-repo'
const alice: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-alice',
  workspaceId: null,
  role: 'member'
}
const chat = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ALICES_CHAT = chat(1)
const OWNERS_CHAT = chat(2)
const OWNERS_WORKSPACE_CHAT = chat(3)
const OWNERS_OTHER_CHAT = chat(4)

const device = fake<BotShareDevice>({ botId: SHARED.id, accountId: 'acct-alice', name: 'Alice' })
const TEAMMATE = botShareCallerScopeOf(device, [BOTS_SHARE_WORKSPACES_CAPABILITY], 'full')
const MEMBER = botShareCallerScopeOf(device, [BOTS_SHARE_WORKSPACES_CAPABILITY], 'member')
const CHATS_ONLY = botShareCallerScopeOf(device, [], 'full')
const OWNER: RpcCallerScope = { kind: 'owner' }

const worktree = (id: string, repoId: string) => ({
  id,
  repoId,
  path: id.split('::')[1],
  displayName: id,
  isArchived: false,
  isMainWorktree: false,
  lineage: null,
  parentWorktreeId: null,
  childWorktreeIds: []
})
const folder = (id: string) => ({ id, projectGroupId: `group-${id}`, path: `/f/${id}`, name: id })
const repo = (id: string, projectGroupId: string) => ({
  id,
  path: `/r/${id}`,
  projectGroupId
})

let directory: string
let db: OrchestrationDb
let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher
let scanned: string[]
let lineage: Record<string, unknown>
const workerRecord = (id: string) => ({
  childWorkspaceKey: `worktree:${id}`,
  parentWorkspaceKey: HOME,
  origin: 'orchestration',
  capture: 'confirmed',
  createdAt: 1
})

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'teammate-workspaces-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const store = {
    getRepos: () => [repo('repo-agent', 'group-agent'), repo('repo-owner', 'group-owner')],
    getBots: () => [SHARED],
    getFolderWorkspaces: () => [folder('home-shared'), folder('owner-folder')],
    getProjectGroups: () => [],
    // The worker was started from the bot's home: its record parents it there.
    getAllWorkspaceLineage: () => lineage,
    getAllCrossStoreWorkspaceLineage: () => ({}),
    peekWorktreeMetaForHost: () => undefined,
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    getSettings: () => ({})
  }
  scanned = [WORKER, OWNERS, OWNERS_IN_AGENT_REPO]
  lineage = { [`worktree:${WORKER}`]: workerRecord(WORKER) }
  runtime = new OrcaRuntimeService(fake(withInMemorySessions(store)))
  // The host's cached worktree scan, which the set reads.
  vi.spyOn(
    fake<{ snapshot: () => Promise<unknown> }>(runtime.parts.catalog.worktreeCatalog),
    'snapshot'
  ).mockImplementation(async () => ({
    worktrees: scanned.map((id) => worktree(id, id.split('::')[0])),
    platformByRepoId: new Map()
  }))
  vi.spyOn(runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)
  vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb').mockReturnValue(db)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([SHARED])
  vi.spyOn(runtime.parts.catalog, 'listVisibleRepos').mockReturnValue(fake(store.getRepos()))
  vi.spyOn(runtime, 'listVisibleFolderWorkspaces').mockReturnValue(
    fake(store.getFolderWorkspaces())
  )
  vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue(
    fake({
      terminals: [HOME, WORKER, OWNERS].map((worktreeId) => ({ worktreeId, handle: worktreeId })),
      totalCount: 3,
      truncated: false
    })
  )
  vi.spyOn(runtime.parts.overview, 'getWorktreePs').mockResolvedValue(
    fake({
      worktrees: [HOME, WORKER, OWNERS, 'folder:owner-folder'].map((worktreeId) => ({
        worktreeId
      })),
      totalCount: 4,
      truncated: false
    })
  )
  vi.spyOn(runtime.parts.chats, 'restoreStructuredAgentSessionTabs').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.tabs.sessionTabsInventory, 'supportsAuthority').mockReturnValue(false)
  vi.spyOn(runtime.parts.tabs.sessionTabsInventory, 'listAll').mockResolvedValue([
    tabs(HOME, [ALICES_CHAT, OWNERS_CHAT]),
    tabs(WORKER, [OWNERS_WORKSPACE_CHAT]),
    tabs(OWNERS, [])
  ])
  // Chat records: Alice's and the owner's chats live in the bot's home.
  db.botConversationActsFor.recordBotConversationActsFor(ALICES_CHAT, { actsFor: [alice] })
  db.botConversationActsFor.recordBotConversationActsFor(OWNERS_CHAT, {
    actsFor: [...OWNER_ACTS_FOR]
  })
  const workspaceOf = new Map([
    [ALICES_CHAT, HOME],
    [OWNERS_CHAT, HOME],
    [OWNERS_WORKSPACE_CHAT, WORKER],
    [OWNERS_OTHER_CHAT, OWNERS]
  ])
  setStructuredAgentSessionHost(
    fake<StructuredAgentSessionHost>({
      deps: {
        store: {
          listConversations: () => [],
          getConversation: (id: string) =>
            workspaceOf.has(id) ? { location: { workspaceId: workspaceOf.get(id) } } : null
        }
      }
    })
  )
  dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
})

afterEach(() => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

function tabs(worktree: string, sessionIds: string[]): RuntimeMobileSessionTabsResult {
  return {
    worktree,
    publicationEpoch: 'e',
    snapshotVersion: 1,
    activeGroupId: 'g',
    activeTabId: sessionIds.at(-1) ?? null,
    activeTabType: sessionIds.length > 0 ? 'agent-session' : null,
    tabGroups: [{ id: 'g', activeTabId: sessionIds[0] ?? null, tabOrder: sessionIds }],
    tabs: sessionIds.map((sessionId) => ({
      type: 'agent-session',
      id: sessionId,
      title: sessionId,
      sessionId,
      agent: 'claude',
      isActive: false
    }))
  }
}

function options(scope: RpcCallerScope): RpcDispatchStreamingOptions {
  return {
    callerScope: scope,
    pairedDeviceId: 'share-device',
    clientKind: 'runtime',
    clientCapabilities: remoteRuntimeClientCapabilities(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
  }
}

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

async function call(scope: RpcCallerScope, method: string, params?: unknown) {
  const response = await dispatcher.dispatch(
    { id: 'r1', authToken: '', method, params },
    options(scope)
  )
  return response.ok ? { result: response.result } : response.error
}

/** `field`'s rows of a call's answer, each by `key`. */
async function listed(scope: RpcCallerScope, method: string, field: string, key = 'id') {
  const answer = z
    .object({ result: z.record(z.string(), z.unknown()) })
    .parse(await call(scope, method, {}))
  return z
    .array(z.looseObject({ [key]: z.string() }))
    .parse(answer.result[field])
    .map((row) => row[key])
}

const TabsEvent = z.looseObject({
  type: z.string(),
  worktree: z.string().optional(),
  snapshots: z.array(z.looseObject({ worktree: z.string() })).optional()
})

const StreamedEvent = z.looseObject({
  type: z.string(),
  subscriptionId: z.string().optional(),
  worktreeId: z.string().optional(),
  repoId: z.string().optional(),
  batch: z.looseObject({ worktreeId: z.string() }).optional()
})

describe('a workspace teammate on a shared agent', () => {
  it('is admitted to workspace methods only when its Orca works in workspaces, never to the owner’s own', async () => {
    expect(await call(CHATS_ONLY, 'repo.list', {})).toMatchObject({ code: 'forbidden' })
    expect(await call(TEAMMATE, 'repo.list', {})).toHaveProperty('result')
    for (const method of ['notifications.subscribe', 'accounts.subscribe', 'settings.set']) {
      expect(await call(TEAMMATE, method, {})).toMatchObject({ code: 'forbidden' })
    }
  })

  it('reads folders in the agent’s workers’ workspaces, which a chats-only teammate cannot', async () => {
    const read = vi
      .spyOn(runtime, 'readFileExplorerDir')
      .mockResolvedValue(fake([{ name: 'README.md', isDirectory: false }]))
    const readDir = { worktree: `id:${WORKER}`, relativePath: '' }
    expect(await call(TEAMMATE, 'files.readDir', readDir)).toMatchObject({
      result: [{ name: 'README.md' }]
    })
    expect(read).toHaveBeenCalledWith(`id:${WORKER}`, '', { allowProjectFolderLinks: true })
    read.mockClear()
    expect(await call(CHATS_ONLY, 'files.readDir', readDir)).toMatchObject({ code: 'not_found' })
    expect(read).not.toHaveBeenCalled()
  })

  it('lists only the agent’s home and its workers’ workspaces; the owner lists everything', async () => {
    expect(await listed(TEAMMATE, 'repo.list', 'repos')).toEqual(['repo-agent'])
    expect(await listed(OWNER, 'repo.list', 'repos')).toEqual(['repo-agent', 'repo-owner'])
    expect(await listed(TEAMMATE, 'folderWorkspace.list', 'folderWorkspaces')).toEqual([
      'home-shared'
    ])
    expect(await listed(OWNER, 'folderWorkspace.list', 'folderWorkspaces')).toEqual([
      'home-shared',
      'owner-folder'
    ])
    expect(await listed(TEAMMATE, 'worktree.ps', 'worktrees', 'worktreeId')).toEqual([HOME, WORKER])
    expect(await call(TEAMMATE, 'worktree.ps', {})).toMatchObject({ result: { totalCount: 2 } })
    expect(await listed(OWNER, 'worktree.ps', 'worktrees', 'worktreeId')).toHaveLength(4)
    // The agent's workspaces alone; whose terminals in the Home is the listing's own question.
    expect(await listed(TEAMMATE, 'terminal.list', 'terminals', 'worktreeId')).toEqual([
      HOME,
      WORKER
    ])
    expect(await listed(OWNER, 'terminal.list', 'terminals', 'worktreeId')).toEqual([
      HOME,
      WORKER,
      OWNERS
    ])
  })

  it('nests only the agent’s workers; the owner’s other tasks, titles and parents never reach a teammate or a Member', async () => {
    const paneOf = (tabId: string) => `${tabId}:${chat(9)}`
    const home = chatPaneKey(OWNERS_WORKSPACE_CHAT)
    const elsewhere = chatPaneKey(OWNERS_OTHER_CHAT)
    const [worker, placed, owners] = ['worker-tab', 'placed-tab', 'owner-tab'].map(paneOf)
    const terminals = new Map([
      [worker, WORKER],
      [placed, WORKER],
      [owners, OWNERS]
    ])
    const ids = { taskId: 't', dispatchId: 'd', dispatchStatus: 'completed' }
    const work = {
      ...ids,
      taskTitle: 'private title',
      displayName: 'private name',
      parentTerminalHandle: 'private parent',
      coordinatorHandle: 'private coordinator',
      orchestrationRunId: 'private run'
    }
    const contexts = {
      [worker]: { ...work, parentPaneKey: home },
      [placed]: { ...work, parentPaneKey: elsewhere },
      [owners]: { ...work, parentPaneKey: home },
      [home]: work
    }
    const restoredContexts = {
      [worker]: { ...work, restoredParentPaneKey: home },
      [placed]: { ...work, restoredParentPaneKey: elsewhere }
    }
    vi.spyOn(runtime.parts.records, 'getTerminalWorktreeIdForPaneKey').mockImplementation(
      (paneKey) => terminals.get(paneKey) ?? null
    )
    vi.spyOn(runtime.parts.crew, 'readAgentOrchestrationSince').mockReturnValue(
      fake({ contexts, restoredContexts, revision: 7 })
    )
    expect(await call(TEAMMATE, 'agentActivity.orchestration', {})).toEqual({
      result: {
        contexts: { [worker]: { ...ids, parentPaneKey: home } },
        restoredContexts: { [worker]: { ...ids, restoredParentPaneKey: home } }
      }
    })
    expect(await call(MEMBER, 'agentActivity.orchestration', {})).toEqual({
      result: { contexts: {}, restoredContexts: {} }
    })
    expect(await call(CHATS_ONLY, 'agentActivity.orchestration', {})).toMatchObject({
      code: 'forbidden'
    })
    expect(await call(OWNER, 'agentActivity.orchestration', {})).toEqual({
      result: { contexts, restoredContexts, revision: 7 }
    })
  })

  it.each([['full access', TEAMMATE]])(
    'never nests a workspace taken off the agent while its repos are still scanned, for %s',
    async (_, scope) => {
      const paneOf = (tabId: string) => `${tabId}:${chat(9)}`
      const [parent, child] = ['parent-tab', 'child-tab'].map(paneOf)
      vi.spyOn(runtime.parts.records, 'getTerminalWorktreeIdForPaneKey').mockReturnValue(WORKER)
      const work = { taskId: 't', dispatchId: 'd', parentPaneKey: parent }
      vi.spyOn(runtime.parts.crew, 'readAgentOrchestrationSince').mockReturnValue(
        fake({ contexts: { [child]: work }, revision: 7 })
      )
      const { catalog } = runtime.parts
      const row = worktree(WORKER, 'repo-agent')
      const owned = { ...row, botOwner: { installationId: '', botId: SHARED.id, how: 'created' } }
      const scanOf = (rows: unknown[]) =>
        fake<never>({ worktrees: rows, platformByRepoId: new Map() })
      const read = () => call(scope, 'agentActivity.orchestration', {})
      vi.mocked(catalog.worktreeCatalog.snapshot).mockRestore()
      lineage = {}

      const compute = vi.spyOn(catalog.worktreeCatalog, 'compute')
      compute.mockResolvedValueOnce(scanOf([owned]))
      expect(await read()).toEqual({ result: { contexts: { [child]: work } } })

      catalog.invalidateResolvedWorktreeCache()
      const slow = Promise.withResolvers<never>()
      compute.mockReturnValueOnce(slow.promise).mockResolvedValue(scanOf([row]))
      const answer = read()
      await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(2))
      catalog.invalidateResolvedWorktreeCache()
      slow.resolve(scanOf([owned]))
      expect(await answer).toEqual({ result: { contexts: {} } })

      // An empty success would clear the reader's nesting with nothing asking again.
      catalog.invalidateResolvedWorktreeCache()
      compute.mockImplementation(async () => {
        catalog.invalidateResolvedWorktreeCache()
        return scanOf([owned])
      })
      expect(await read()).toMatchObject({ code: 'runtime_error', message: 'workspaces_changed' })
    }
  )

  it('streams only the agent’s workspaces’ events and none of the host’s own', async () => {
    const summarize = (event: z.infer<typeof StreamedEvent>) =>
      `${event.type}:${event.batch?.worktreeId ?? event.worktreeId ?? event.repoId}`
    // The host's own terminals, each in its workspace's host list.
    runtime.parts.registry.registerPty('p1', HOME)
    runtime.parts.registry.registerPty('p2', OWNERS)
    runtime.parts.registry.registerPty('p3', WORKER)
    const events: RuntimeClientEvent[] = [
      { type: 'worktreesChanged', repoId: 'repo-agent' },
      { type: 'worktreesChanged', repoId: 'repo-owner' },
      { type: 'pullRequestChanged', worktreeId: OWNERS, repoId: 'repo-owner', branch: 'b' },
      { type: 'pullRequestChanged', worktreeId: WORKER, repoId: 'repo-agent', branch: 'b' },
      {
        type: 'terminalSideEffects',
        batch: { ptyId: 'p1', seq: 1, facts: [{ kind: 'bell' }], worktreeId: HOME }
      },
      {
        type: 'terminalSideEffects',
        batch: { ptyId: 'p2', seq: 1, facts: [{ kind: 'bell' }], worktreeId: OWNERS }
      },
      {
        type: 'terminalSideEffects',
        batch: { ptyId: 'p3', seq: 1, facts: [{ kind: 'bell' }], worktreeId: WORKER }
      },
      { type: 'agentHeldForUnsentText', noticeId: 'n1', agent: 'claude', worktreeId: HOME },
      { type: 'agentHeldForUnsentText', noticeId: 'n2', agent: 'claude', worktreeId: OWNERS },
      { type: 'agentHeldForUnsentText', noticeId: 'n3', agent: 'claude', worktreeId: WORKER },
      { type: 'activateWorktree', repoId: 'repo-agent', worktreeId: WORKER },
      { type: 'settingsChanged', keys: ['theme'] },
      { type: 'botsChanged', botIds: ['bot-other'] }
    ]
    // A terminal in the Home that is not in their own list (the owner's) is not theirs to hear.
    expect((await clientEvents(TEAMMATE, events)).map(summarize)).toEqual([
      'worktreesChanged:repo-agent',
      `pullRequestChanged:${WORKER}`,
      `terminalSideEffects:${WORKER}`,
      `agentHeldForUnsentText:${WORKER}`
    ])
    expect(await clientEvents(OWNER, events)).toHaveLength(13)
  })

  it('lists to a Member the Home alone, and tells them of their own chats’ workers alone', async () => {
    const person = { accountId: 'acct-alice', name: 'Alice', email: 'alice@example.invalid' }
    const share = { kind: 'account' as const, shareId: 's', addedAt: 1, acceptedAt: 1, ...person }
    vi.mocked(runtime.parts.bots.records.list).mockReturnValue([{ ...SHARED, shares: [share] }])
    expect(await listed(MEMBER, 'worktree.ps', 'worktrees', 'worktreeId')).toEqual([HOME])
    const seesAgent = vi.mocked(runtime.parts.overview.getWorktreePs).mock.calls[0]?.[4]?.seesAgent
    expect([ALICES_CHAT, OWNERS_CHAT].map((id) => seesAgent?.(chatPaneKey(id)))).toEqual([
      true,
      false
    ])
    const moved = [ALICES_CHAT, OWNERS_CHAT].map((sessionId): RuntimeClientEvent => ({
      type: 'orchestrationSessionWorkersChanged',
      sessionId
    }))
    expect(await clientEvents(MEMBER, moved)).toEqual([moved[0]])
    expect(await clientEvents(TEAMMATE, moved)).toEqual(moved)
  })

  it('counts a window’s terminal whose state is unknown, which keeps its worktree from being cleaned up', async () => {
    vi.mocked(runtime.parts.overview.getWorktreePs).mockRestore()
    runtime.parts.graph.attachWindow(1)
    const pane = { tabId: 'tab-1', leafId: 'leaf-1', worktreeId: WORKER }
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [{ ...pane, title: null, activeLeafId: pane.leafId, layout: null }],
      leaves: [{ ...pane, paneRuntimeId: 1, ptyId: 'pty-lost' }]
    })
    // Its host is out of reach, and only the pane still names it.
    vi.spyOn(runtime.parts.records, 'ptysVisibleTo').mockReturnValue(new Map())
    vi.spyOn(runtime.parts.registry, 'refreshPtyWorktreeRecordsFromController').mockResolvedValue(
      new Set()
    )
    vi.spyOn(runtime.parts.ptyHost, 'getPtyLivenessVerdict').mockReturnValue({
      status: 'unverifiable',
      reason: 'host lost'
    })
    const { worktrees } = await runtime.parts.overview.getWorktreePs()
    expect(
      worktrees.map(({ worktreeId, unverifiableTerminalCount }) => [
        worktreeId,
        unverifiableTerminalCount
      ])
    ).toContainEqual([WORKER, 1])
  })

  it('says nothing of a terminal held in a worktree that has left the agent', async () => {
    const held: RuntimeClientEvent = {
      type: 'agentHeldForUnsentText',
      noticeId: 'n1',
      agent: 'claude',
      worktreeId: WORKER
    }
    const leave = (): RuntimeClientEvent[] => {
      lineage = {}
      return [
        { type: 'worktreesChanged', repoId: 'repo-agent' },
        { ...held, noticeId: 'n2' }
      ]
    }
    const received = await clientEvents(TEAMMATE, [held], leave)
    expect(received.filter(({ type }) => type === held.type)).toEqual([held])
  })

  it('ends the tab list of a worker that moved elsewhere, and sends none of its later tabs', async () => {
    const listen = vi.spyOn(runtime.parts.tabs, 'onMobileSessionTabsChanged')
    vi.spyOn(
      runtime.parts.tabs.sessionTabsInventory,
      'listAllWithChangeSequence'
    ).mockResolvedValue({
      snapshots: [tabs(HOME, [ALICES_CHAT]), tabs(WORKER, [OWNERS_WORKSPACE_CHAT])],
      changeSequence: 0
    })
    const received: z.infer<typeof TabsEvent>[] = []
    await dispatcher.ensureMethodLoaded('session.tabs.subscribeAll')
    void dispatcher.dispatchStreamingObjects(
      { id: 's1', authToken: '', method: 'session.tabs.subscribeAll', params: {} },
      (response) => void (response.ok && received.push(TabsEvent.parse(response.result))),
      { ...options(TEAMMATE), connectionId: 'c-tabs' }
    )
    // The stream's own modules load with the first call, which takes seconds on a busy machine.
    await vi.waitFor(
      () => expect(received[0]?.snapshots?.map(({ worktree }) => worktree)).toEqual([HOME, WORKER]),
      { timeout: 10_000 }
    )
    const change = listen.mock.calls[0]![0]
    lineage = {
      [`worktree:${WORKER}`]: {
        ...workerRecord(WORKER),
        parentWorkspaceKey: 'folder:owner-folder'
      }
    }
    runtime.parts.events.emitClientEvent({ type: 'worktreesChanged', repoId: 'repo-agent' })
    change({ ...tabs(WORKER, [OWNERS_WORKSPACE_CHAT, chat(5)]), snapshotVersion: 2 }, 1_000)
    change({ ...tabs(WORKER, [OWNERS_WORKSPACE_CHAT, chat(6)]), snapshotVersion: 3 }, 1_001)
    change({ ...tabs(HOME, [ALICES_CHAT, chat(7)]), snapshotVersion: 2 }, 1_002)
    await vi.waitFor(() => expect(received.at(-1)?.worktree).toBe(HOME))
    expect(received.slice(1, -1)).toEqual([
      expect.objectContaining({ worktree: WORKER, removed: true, tabs: [] })
    ])
    expect(JSON.stringify(received)).not.toContain(chat(6))
    // Back at the agent, its tabs are there again without another change.
    lineage = { [`worktree:${WORKER}`]: workerRecord(WORKER) }
    runtime.parts.events.emitClientEvent({ type: 'worktreesChanged', repoId: 'repo-agent' })
    await vi.waitFor(() => expect(received.at(-1)?.worktree).toBe(WORKER))
    expect(JSON.stringify(received.at(-1))).toContain(chat(6))
  })
})

/** The client-events a caller receives for `events`, each judged as the host publishes it; `moving`
 *  first changes the host and returns the events that announce it. */
async function clientEvents(
  scope: RpcCallerScope,
  events: RuntimeClientEvent[],
  moving?: () => RuntimeClientEvent[]
): Promise<z.infer<typeof StreamedEvent>[]> {
  const received: z.infer<typeof StreamedEvent>[] = []
  let subscriptionId = ''
  const done = dispatcher.dispatchStreamingObjects(
    { id: 's1', authToken: '', method: 'runtime.clientEvents.subscribe', params: {} },
    (response) => {
      const event = response.ok ? StreamedEvent.parse(response.result) : null
      if (event?.type === 'ready') {
        subscriptionId = event.subscriptionId ?? ''
      } else if (event && event.type !== 'end') {
        received.push(event)
      }
    },
    { ...options(scope), connectionId: `c-${scope.kind}` }
  )
  await vi.waitFor(() => expect(subscriptionId).not.toBe(''))
  // As the host's own producers publish them, then one every caller receives, to know all arrived.
  for (const event of [...events, ...(moving?.() ?? []), { type: 'agentListChanged' as const }]) {
    runtime.parts.events.emitClientEvent(event)
  }
  await vi.waitFor(() => expect(received.at(-1)?.type).toBe('agentListChanged'))
  runtime.parts.events.subscriptions.cleanup(subscriptionId)
  await done
  return received.slice(0, -1)
}
