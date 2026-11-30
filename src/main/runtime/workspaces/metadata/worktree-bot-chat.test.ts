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

const ID = 'repo-local::/fixture/local'
const HOME = 'folder:bot-home'
const ASSIGNMENT: WorktreeBotChat = {
  homeWorkspaceId: HOME,
  homeInstallationId: 'bot-installation',
  chatId: 'project-chat'
}
let appDir = ''
afterEach(() => rmSync(appDir, { recursive: true, force: true }))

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
    selector: 'identity:wt2:local:instance-local',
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

it('persists explicit placement through unrelated writes and a reopen without changing lineage or terminal sessions', async () => {
  const { store, readState } = await setup()
  const target = hostWorktreeTarget({ id: ID, hostId: 'local' })
  store.setFolderParentLineage(target, {
    childWorkspaceKey: worktreeWorkspaceKey(ID),
    childInstanceId: 'instance-local',
    parentWorkspaceKey: HOME,
    parentInstanceId: 'bot-home',
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: 1
  })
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
  expect((await update(store, ASSIGNMENT)).botChat).toEqual(ASSIGNMENT)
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
