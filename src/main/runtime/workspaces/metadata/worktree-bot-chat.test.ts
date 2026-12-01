// @orca-isolated-worker
import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  fixture,
  withReopenedProfileStore
} from '../../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeBotChat } from '../../../../shared/bots/worktree-bot-chat'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import { updateRuntimeManagedWorktreeMetadata } from './runtime-managed-worktree-metadata'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachments'
import type { Store } from '../../../persistence/loading-store/store'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcContext } from '../../rpc/core'
import { WORKTREE_SET_BOT_CHAT_METHOD } from '../../rpc/methods/workspaces/worktree-set-bot-chat-method'
import { WORKTREE_SHOW_METHOD } from '../../rpc/methods/workspaces/worktree-show-method'
import { BOT_WORKTREE_CHAT_METHODS } from '../../rpc/methods/bots-worktree-chat'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { OrcaRuntimeRpcServer } from '../../rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../rpc/methods/host-management/status'
import { createOrchestrationEnvironmentTransport } from '../../../ipc/runtime-environments/requests/orchestration-environment-transport'
import { callRuntimeEnvironment } from '../../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import {
  encodePairingOffer,
  parsePairingCode
} from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import {
  addEnvironmentFromPairingCode,
  updateEnvironmentFromPairingCode
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'

const ID = 'repo-local::/fixture/local'
const HOME = 'folder:bot-home'
const SELECTOR = 'identity:wt2:local:instance-local'
const ASSIGNMENT: WorktreeBotChat = {
  homeWorkspaceId: HOME,
  homeInstallationId: 'bot-installation',
  chatId: 'project-chat'
}
let appDir = ''
const servers: OrcaRuntimeRpcServer[] = []
const databases: OrchestrationDb[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
  databases.splice(0).forEach((db) => db.close())
  setStructuredAgentSessionHost(null)
  rmSync(appDir, { recursive: true, force: true })
})

async function setup() {
  appDir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  return await fixture()
}

function readWorktree(store: Store, hostId: ExecutionHostId = 'local') {
  const git = {
    path: '/fixture/local',
    head: 'abc',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false
  }
  const worktree = mergeWorktree('repo-local', git, store.getWorktreeMetaForHost(ID, hostId))
  return {
    ...worktree,
    linkedItems: getWorkspaceAttachments(worktree),
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    workspaceLineage: store.getWorkspaceLineage(worktreeWorkspaceKey(ID)) ?? null,
    crossStoreLineage: store.getCrossStoreWorkspaceLineage(worktreeWorkspaceKey(ID)) ?? undefined,
    git
  }
}

function update(store: Store, botChat: WorktreeBotChat, hostId: ExecutionHostId = 'local') {
  const read = () => readWorktree(store, hostId)
  return updateRuntimeManagedWorktreeMetadata({
    selector: SELECTOR,
    store,
    updates: { botChat },
    ports: {
      resolveWorktree: async () => read(),
      resolveParent: async () => {
        throw new Error('Assignment must not resolve or change a parent')
      },
      validateParent: () => {
        throw new Error('Assignment must not change a parent')
      },
      readStoreInstallationId: async () => 'bot-installation',
      invalidateResolved: () => {},
      invalidateScan: () => {
        throw new Error('Assignment must not scan Git')
      },
      notifyChanged: () => {},
      showWorktree: async () => read()
    }
  })
}

function attachLocalHome(store: Store) {
  store.setFolderParentLineage(hostWorktreeTarget({ id: ID, hostId: 'local' }), {
    childWorkspaceKey: worktreeWorkspaceKey(ID),
    childInstanceId: 'instance-local',
    parentWorkspaceKey: HOME,
    parentInstanceId: 'bot-home',
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: 1
  })
}

function writePlacement(
  store: Store,
  botChat: WorktreeBotChat,
  installationId: string,
  callerScope?: RpcContext['callerScope']
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isolated ports for the real chat validator and metadata writer.
  const runtime = {
    readStoreInstallationId: async () => installationId,
    bots: { list: () => [{ folderWorkspaceId: 'bot-home' }] },
    ensureStructuredAgentSessionHost: async () => {},
    getOrchestrationDb: () => null,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    updateManagedWorktreeMeta: (_selector: string, updates: { botChat: WorktreeBotChat }) =>
      update(store, updates.botChat)
  } as unknown as RpcContext['runtime']
  return WORKTREE_SET_BOT_CHAT_METHOD.handler(
    { worktree: SELECTOR, botChat },
    { runtime, callerScope }
  )
}

it('persists explicit placement through unrelated writes and a reopen without changing lineage or terminal sessions', async () => {
  const { store, readState } = await setup()
  const target = hostWorktreeTarget({ id: ID, hostId: 'local' })
  attachLocalHome(store)
  await store.flushPendingOrThrowAsync()
  const before = readState()
  expect((await update(store, ASSIGNMENT)).botChat).toEqual(ASSIGNMENT)
  store.setWorktreeMeta(target, { comment: 'another worker changed metadata' })
  await store.flushPendingOrThrowAsync()
  const saved = readState()
  expect(saved.workspaceLineageByChildKey).toEqual(before.workspaceLineageByChildKey)
  expect(saved.workspaceSession).toEqual(before.workspaceSession)
  expect(saved.workspaceSessionsByHostId).toEqual(before.workspaceSessionsByHostId)
  await withReopenedProfileStore(saved, 'reopened-chat.json', (reopened) => {
    expect(reopened.getWorktreeMetaForHost(ID, 'local')?.botChat).toEqual(ASSIGNMENT)
  })
  expect((await update(store, { ...ASSIGNMENT, chatId: null })).botChat?.chatId).toBeNull()
})

it('only persists an open destination when the bot home is on this installation', async () => {
  const { store } = await setup()
  attachLocalHome(store)
  const chatId = '54889ba4-947c-4531-8221-8ab6aea262a9'
  const chat = agentSessionConversationView(
    agentSessionRecordFixture({ sessionId: chatId, location: { workspaceId: HOME } })
  )
  let closed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mail validator reads the projected conversation and its open tab.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: (id: string) => (id === chatId ? chat : null),
        listConversations: () => [chat],
        isSessionTabRetired: () => closed
      }
    }
  } as unknown as StructuredAgentSessionHost)
  const assignment = { ...ASSIGNMENT, chatId }
  await expect(writePlacement(store, assignment, 'bot-installation')).resolves.toMatchObject({
    worktree: { botChat: assignment }
  })
  closed = true
  await expect(
    writePlacement(store, assignment, 'bot-installation', { kind: 'runtime-paired', grants: [] })
  ).rejects.toThrow('Name an open chat')
  const cleared = { ...assignment, chatId: null }
  await writePlacement(store, cleared, 'bot-installation')
  await expect(writePlacement(store, assignment, 'bot-installation')).rejects.toThrow(
    'Name an open chat'
  )
  expect(store.getWorktreeMetaForHost(ID, 'local')?.botChat).toEqual(cleared)
})

function attachPairedHome(store: Store, installationId: string) {
  store.setCrossStoreWorkspaceLineage(
    {
      childWorkspaceKey: worktreeWorkspaceKey(ID),
      childInstanceId: 'instance-local',
      parent: {
        workspaceKey: HOME,
        instanceId: 'bot-home',
        installationId,
        botOwned: true
      },
      origin: 'manual',
      capture: { source: 'bot-hand-over', confidence: 'explicit' },
      createdAt: 1
    },
    'local'
  )
}

it('binds paired placement to the exact home installation and checkout occupant, refusing another bot or host', async () => {
  const { store } = await setup()
  const target = hostWorktreeTarget({ id: ID, hostId: 'local' })
  attachPairedHome(store, ASSIGNMENT.homeInstallationId)
  await expect(
    update(store, { ...ASSIGNMENT, homeInstallationId: 'another-host' })
  ).rejects.toThrow('no longer attached')
  await expect(
    update(store, { ...ASSIGNMENT, homeWorkspaceId: 'folder:other-bot' })
  ).rejects.toThrow('no longer attached')
  const twin = hostWorktreeTarget({ id: ID, hostId: 'ssh:twin-host' })
  store.setWorktreeMeta(twin, { instanceId: 'twin-instance' })
  await expect(update(store, ASSIGNMENT, 'ssh:twin-host')).rejects.toThrow('no longer attached')
  expect(store.getWorktreeMetaForHost(ID, 'ssh:twin-host')?.botChat).toBeUndefined()
  store.setWorktreeMeta(target, { instanceId: 'replacement-instance' })
  await expect(update(store, ASSIGNMENT)).rejects.toThrow('no longer attached')
})

async function pairableRuntime(
  runtime: OrcaRuntimeService,
  root: string,
  methods: ConstructorParameters<typeof OrcaRuntimeRpcServer>[0]['methods']
) {
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: root,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...(methods ?? [])]
  })
  servers.push(server)
  await server.start()
  const pairing = server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'Fixture'
  })
  if (!pairing.available) {
    throw new Error('Loopback runtime pairing is unavailable')
  }
  return { server, code: pairing.pairingUrl, offer: parsePairingCode(pairing.pairingUrl)! }
}

it('accepts an explicit paired move only after an authenticated lookup to the pinned attached home', async () => {
  const { store } = await setup()
  const homePath = join(appDir, 'home')
  mkdirSync(homePath)
  const homeId = await loadOrCreateHostInstallationId(homePath)
  const workspaceId = await loadOrCreateHostInstallationId(appDir)
  const homeChat = '39c9d565-f6f0-4b13-af63-102defefd254'
  const sideChat = '4df82c37-dc82-4936-8a7b-171777ff00a8'
  const otherChat = 'bbebc8d0-6113-4138-846a-a21620695409'
  const chats = [homeChat, sideChat].map((sessionId) =>
    agentSessionConversationView(
      agentSessionRecordFixture({ sessionId, location: { workspaceId: HOME } })
    )
  )
  chats.push(
    agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId: otherChat,
        location: { workspaceId: 'folder:another-bot' }
      })
    )
  )
  let sideClosed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read-only record and tab ports are used.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: (id: string) => chats.find((chat) => chat.sessionId === id) ?? null,
        listConversations: () => chats,
        isSessionTabRetired: (id: string) => id === sideChat && sideClosed
      }
    }
  } as unknown as StructuredAgentSessionHost)

  attachPairedHome(store, homeId)
  const worktreeRuntime = new OrcaRuntimeService(null, undefined, {
    orchestrationEnvironmentTransport: createOrchestrationEnvironmentTransport()
  })
  vi.spyOn(worktreeRuntime, 'readStoreInstallationId').mockResolvedValue(workspaceId)
  vi.spyOn(worktreeRuntime, 'readBotWorkspacePlace').mockReturnValue(null)
  vi.spyOn(worktreeRuntime, 'showManagedWorktree').mockImplementation(async () =>
    readWorktree(store)
  )
  vi.spyOn(worktreeRuntime, 'updateManagedWorktreeMeta').mockImplementation(async (_, updates) =>
    update(store, updates.botChat!)
  )
  const workspace = await pairableRuntime(worktreeRuntime, appDir, [
    WORKTREE_SHOW_METHOD,
    WORKTREE_SET_BOT_CHAT_METHOD
  ])
  const forward = await addEnvironmentFromPairingCode(homePath, {
    name: 'Worktree host',
    pairingCode: workspace.code
  })
  const homeRuntime = new OrcaRuntimeService()
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  vi.spyOn(homeRuntime, 'getOrchestrationDb').mockReturnValue(db)
  const homeIdentity = vi.spyOn(homeRuntime, 'readStoreInstallationId').mockResolvedValue(homeId)
  vi.spyOn(homeRuntime.bots, 'list').mockReturnValue([
    makeTestBot({ id: 'bot', folderWorkspaceId: 'bot-home', chatSessionId: homeChat })
  ])
  vi.spyOn(homeRuntime, 'ensureStructuredAgentSessionHost').mockImplementation(async () => {})
  vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer').mockImplementation(
    async (selector, method, params, timeout) => {
      const response = await callRuntimeEnvironment(homePath, selector, method, params, timeout)
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return response.result
    }
  )
  const home = await pairableRuntime(homeRuntime, homePath, BOT_WORKTREE_CHAT_METHODS)
  const reverse = await addEnvironmentFromPairingCode(appDir, {
    name: 'Bot host',
    pairingCode: encodePairingOffer({ ...home.offer, hostDescriptor: undefined })
  })
  const move = (chatId?: string | null) =>
    sendRemoteRuntimeRequestOnSocket(
      pairedRuntimeConnectionFromOffer(home.offer),
      'bots.worktreeChat',
      { botId: 'bot', worktree: SELECTOR, worktreeEnvironmentId: forward.id, chatId },
      10_000
    )
  const write = (chatId: string | null) =>
    sendRemoteRuntimeRequestOnSocket(
      pairedRuntimeConnectionFromOffer(workspace.offer),
      'worktree.setBotChat',
      {
        worktree: SELECTOR,
        botChat: { homeWorkspaceId: HOME, homeInstallationId: homeId, chatId }
      },
      10_000
    )

  expect((await move()).ok).toBe(true)
  expect(await move(sideChat)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('add or re-pair the bot host') }
  })
  expect(readWorktree(store).botChat).toBeUndefined()

  await updateEnvironmentFromPairingCode(appDir, reverse.id, { pairingCode: home.code })
  homeIdentity.mockResolvedValue(workspaceId)
  expect(await write(sideChat)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('could not verify the bot home') }
  })
  expect(readWorktree(store).botChat).toBeUndefined()

  homeIdentity.mockResolvedValue(homeId)
  expect((await move(sideChat)).ok).toBe(true)
  expect(await move()).toMatchObject({
    ok: true,
    result: { worktree: { botChat: { chatId: sideChat } } }
  })
  sideClosed = true
  expect(await write(sideChat)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('Name an open chat') }
  })
  expect(await write(otherChat)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('Name an open chat') }
  })
  expect((await move(homeChat)).ok).toBe(true)
  expect(readWorktree(store).botChat?.chatId).toBe(homeChat)
  expect((await move(null)).ok).toBe(true)
  expect(readWorktree(store).botChat?.chatId).toBeNull()
  expect((await move(homeChat)).ok).toBe(true)

  const call = worktreeRuntime.callOrchestrationWorkerServer.bind(worktreeRuntime)
  const readHome = vi.spyOn(worktreeRuntime, 'callOrchestrationWorkerServer')
  sideClosed = false
  readHome.mockImplementationOnce(async (...args) => {
    const result = await call(...args)
    store.setWorktreeMeta(hostWorktreeTarget({ id: ID, hostId: 'local' }), {
      instanceId: 'new-occupant'
    })
    return result
  })
  expect((await write(sideChat)).ok).toBe(false)
  expect(readWorktree(store).botChat?.chatId).not.toBe(sideChat)
  store.setWorktreeMeta(hostWorktreeTarget({ id: ID, hostId: 'local' }), {
    instanceId: 'instance-local'
  })
  await home.server.stop()
  expect(await write(sideChat)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('could not verify the bot home') }
  })
  expect((await write(null)).ok).toBe(true)
  expect(readWorktree(store).botChat?.chatId).toBeNull()
  await store.flushPendingOrThrowAsync()
})
