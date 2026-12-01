import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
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
import type { Store } from '../../../persistence/loading-store/store'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcContext } from '../../rpc/core'
import { WORKTREE_SET_BOT_CHAT_METHOD } from '../../rpc/methods/workspaces/worktree-set-bot-chat-method'

const ID = 'repo-local::/fixture/local'
const HOME = 'folder:bot-home'
const SELECTOR = 'identity:wt2:local:instance-local'
const ASSIGNMENT: WorktreeBotChat = {
  homeWorkspaceId: HOME,
  homeInstallationId: 'bot-installation',
  chatId: 'project-chat'
}
let appDir = ''
afterEach(() => {
  setStructuredAgentSessionHost(null)
  rmSync(appDir, { recursive: true, force: true })
})

async function setup() {
  appDir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  return await fixture()
}

function update(store: Store, botChat: WorktreeBotChat, hostId: ExecutionHostId = 'local') {
  const read = () => {
    const git = {
      path: '/fixture/local',
      head: 'abc',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: false
    }
    return {
      ...mergeWorktree('repo-local', git, store.getWorktreeMetaForHost(ID, hostId)),
      parentWorktreeId: null,
      childWorktreeIds: [],
      lineage: null,
      git
    }
  }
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

it('binds paired placement to the exact home installation and checkout occupant, refusing another bot or host', async () => {
  const { store } = await setup()
  const target = hostWorktreeTarget({ id: ID, hostId: 'local' })
  store.setCrossStoreWorkspaceLineage(
    {
      childWorkspaceKey: worktreeWorkspaceKey(ID),
      childInstanceId: 'instance-local',
      parent: {
        workspaceKey: HOME,
        instanceId: 'bot-home',
        installationId: 'bot-installation',
        botOwned: true
      },
      origin: 'manual',
      capture: { source: 'bot-hand-over', confidence: 'explicit' },
      createdAt: 1
    },
    'local'
  )
  await expect(writePlacement(store, ASSIGNMENT, 'worktree-installation')).rejects.toThrow(
    'Only a paired bot host'
  )
  await expect(
    writePlacement(store, ASSIGNMENT, 'worktree-installation', {
      kind: 'runtime-paired',
      grants: []
    })
  ).resolves.toMatchObject({ worktree: { botChat: ASSIGNMENT } })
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
