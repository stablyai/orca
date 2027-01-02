// #103205: bots.chats.own awaited full-fleet Git scans via readAgentWorkerWorkspaces even though
// worker-workspace classification only reads RuntimeStore metadata and lineage.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { WorkspaceLineage, WorktreeLineage } from '#shared/worktree/lineage-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import * as hostDescriptor from '../../hosts/platform-probe/host-descriptor'

const scanRepo = vi.hoisted(() => vi.fn())
vi.mock('./repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution: scanRepo
}))
vi.mock('electron', () => ({
  BrowserWindow: { fromId: () => null },
  webContents: { fromId: () => null },
  ipcMain: { on: vi.fn(), removeListener: vi.fn(), emit: vi.fn() },
  app: { getPath: () => '/tmp', isPackaged: false }
}))

import { OrcaRuntimeService } from '../../orca-runtime'
import { collectAgentWorkerWorkspaces } from '../process-listing/agent-workspace-set'

const OWN_INSTALLATION_ID = 'inst-local'
const ORCHESTRATION_CAPTURE: WorktreeLineage['capture'] = {
  source: 'orchestration-context',
  confidence: 'explicit'
}

const BOT = makeTestBot({
  id: 'bot-1',
  name: 'Perf Bot',
  folderWorkspaceId: 'folder-bot-home',
  agent: 'claude'
})

const LOCAL_REPO: Repo = {
  id: 'repo-local',
  path: '/work/local',
  displayName: 'local',
  badgeColor: 'blue',
  addedAt: 1,
  kind: 'git'
}

const OFFLINE_REPO: Repo = {
  id: 'repo-offline',
  path: '/work/offline',
  displayName: 'offline',
  badgeColor: 'red',
  addedAt: 1,
  kind: 'git'
}

const SSH_REPO: Repo = {
  id: 'repo-ssh',
  path: '/srv/ssh',
  displayName: 'ssh',
  badgeColor: 'green',
  addedAt: 1,
  kind: 'git',
  connectionId: 'ssh-target-1',
  executionHostId: 'ssh:ssh-target-1'
}

const TWIN_LOCAL_REPO: Repo = {
  id: 'repo-twin',
  path: '/work/twin',
  displayName: 'twin-local',
  badgeColor: 'purple',
  addedAt: 1,
  kind: 'git'
}

const TWIN_SSH_REPO: Repo = {
  id: 'repo-twin',
  path: '/work/twin',
  displayName: 'twin-ssh',
  badgeColor: 'purple',
  addedAt: 1,
  kind: 'git',
  connectionId: 'ssh-target-1',
  executionHostId: 'ssh:ssh-target-1'
}

function worktreeMeta(overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    displayName: '',
    comment: '',
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    isArchived: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    lastActivityAt: 1,
    ...overrides
  }
}

function workspaceLineageMap(
  entries: readonly WorkspaceLineage[]
): Record<WorkspaceKey, WorkspaceLineage> {
  const map: Record<WorkspaceKey, WorkspaceLineage> = {}
  for (const entry of entries) {
    map[entry.childWorkspaceKey] = entry
  }
  return map
}

beforeEach(() => {
  vi.spyOn(hostDescriptor, 'knownHostInstallationId').mockReturnValue(OWN_INSTALLATION_ID)
  scanRepo.mockReset()
  // Any unexpected fleet scan hangs on the offline repo and fails the call/test.
  scanRepo.mockImplementation((path: string) =>
    path === OFFLINE_REPO.path
      ? new Promise(() => {})
      : Promise.resolve({ ok: true, worktrees: [] })
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('resolves bot worker workspaces from store metadata without scanning Git repos', async () => {
  const botHomeKey = folderWorkspaceKey(BOT.folderWorkspaceId)
  const stampedId = `${LOCAL_REPO.id}::/work/local/stamped`
  const lineageId = `${LOCAL_REPO.id}::/work/local/lineage`
  const grandchildId = `${LOCAL_REPO.id}::/work/local/grandchild`
  const sshLegacyId = `${SSH_REPO.id}::/srv/ssh/worker`
  const archivedId = `${LOCAL_REPO.id}::/work/local/archived`
  const orphanId = 'repo-removed::/work/removed/worker'
  const twinAmbiguousId = `${TWIN_LOCAL_REPO.id}::/work/twin/ambiguous`
  const twinOwnedId = `${TWIN_LOCAL_REPO.id}::/work/twin/owned-local`
  const foreignId = `${LOCAL_REPO.id}::/work/local/foreign`

  const meta: Record<string, WorktreeMeta> = {
    [stampedId]: worktreeMeta({
      hostId: 'local',
      instanceId: 'inst-stamped',
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' },
      orchestrationProvenance: { taskId: 'task-from-meta' }
    }),
    [lineageId]: worktreeMeta({
      hostId: 'local',
      instanceId: 'inst-lineage',
      orchestrationProvenance: { taskId: 'task-fallback' }
    }),
    [grandchildId]: worktreeMeta({
      hostId: 'local',
      instanceId: 'inst-grandchild'
    }),
    // Legacy SSH row without meta.hostId still resolves to its sole SSH repo host.
    [sshLegacyId]: worktreeMeta({
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' },
      orchestrationProvenance: { taskId: 'task-ssh' }
    }),
    [archivedId]: worktreeMeta({
      hostId: 'local',
      archivedCheckout: { branch: 'old', archivedAt: 1 },
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' }
    }),
    [orphanId]: worktreeMeta({
      hostId: 'local',
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' }
    }),
    // Unhosted legacy row on a twin repo stays excluded; host-qualified twin row is included.
    [twinAmbiguousId]: worktreeMeta({
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' }
    }),
    [twinOwnedId]: worktreeMeta({
      hostId: 'local',
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' },
      orchestrationProvenance: { taskId: 'task-twin-local' }
    }),
    [foreignId]: worktreeMeta({
      hostId: 'local',
      botOwner: { botId: BOT.id, installationId: 'inst-other-host', how: 'created' }
    })
  }
  for (let i = 0; i < 100; i += 1) {
    meta[`${LOCAL_REPO.id}::/work/local/unrelated-${i}`] = worktreeMeta({ hostId: 'local' })
  }

  const workspaceLineage = workspaceLineageMap([
    {
      childWorkspaceKey: worktreeWorkspaceKey(lineageId),
      childInstanceId: 'inst-lineage',
      parentWorkspaceKey: botHomeKey,
      parentInstanceId: BOT.folderWorkspaceId,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-from-lineage',
      createdAt: 1
    },
    {
      childWorkspaceKey: worktreeWorkspaceKey(archivedId),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-archived',
      createdAt: 1
    },
    {
      childWorkspaceKey: folderWorkspaceKey('folder-nested'),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-folder',
      createdAt: 1
    }
  ])

  const worktreeLineage: Record<string, WorktreeLineage> = {
    [grandchildId]: {
      worktreeId: grandchildId,
      worktreeInstanceId: 'inst-grandchild',
      parentWorktreeId: lineageId,
      parentWorktreeInstanceId: 'inst-lineage',
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      createdAt: 1
    }
  }

  const folders = [
    storeFolderWorkspace({
      id: BOT.folderWorkspaceId,
      projectGroupId: 'group-1',
      folderPath: '/bots/home'
    }),
    storeFolderWorkspace({
      id: 'folder-nested',
      projectGroupId: 'group-1',
      folderPath: '/bots/nested'
    })
  ]

  const store = partialRuntimeStore({
    getBots: () => [BOT],
    getRepos: () => [LOCAL_REPO, OFFLINE_REPO, SSH_REPO, TWIN_LOCAL_REPO, TWIN_SSH_REPO],
    getFolderWorkspaces: () => folders,
    getAllWorktreeMeta: () => meta,
    getWorktreeMeta: (id) => meta[id],
    getAllWorkspaceLineage: () => workspaceLineage,
    getAllWorktreeLineage: () => worktreeLineage
  })

  const runtime = new OrcaRuntimeService(store)
  const viaRuntime = await runtime.parts.catalog.readAgentWorkerWorkspaces([BOT.id])
  expect(scanRepo).not.toHaveBeenCalled()

  const workers = collectAgentWorkerWorkspaces(store, [BOT.id], OWN_INSTALLATION_ID)
  expect(viaRuntime.get(BOT.id)).toEqual([
    { key: worktreeWorkspaceKey(stampedId), taskId: 'task-from-meta' },
    { key: worktreeWorkspaceKey(lineageId), taskId: 'task-from-lineage' },
    { key: worktreeWorkspaceKey(grandchildId) },
    { key: worktreeWorkspaceKey(sshLegacyId), taskId: 'task-ssh' },
    { key: worktreeWorkspaceKey(twinOwnedId), taskId: 'task-twin-local' },
    { key: folderWorkspaceKey('folder-nested'), taskId: 'task-folder' }
  ])
  expect(workers.get(BOT.id)).toEqual(viaRuntime.get(BOT.id))
})

it('includes lineage-only worktrees and skips disabled or unknown bots', () => {
  const botHomeKey = folderWorkspaceKey(BOT.folderWorkspaceId)
  const lineageOnlyId = `${LOCAL_REPO.id}::/work/local/lineage-only`
  const store = partialRuntimeStore({
    getBots: () => [BOT],
    getRepos: () => [LOCAL_REPO],
    getFolderWorkspaces: () => [
      storeFolderWorkspace({
        id: BOT.folderWorkspaceId,
        projectGroupId: 'group-1',
        folderPath: '/bots/home'
      })
    ],
    getAllWorkspaceLineage: () =>
      workspaceLineageMap([
        {
          childWorkspaceKey: worktreeWorkspaceKey(lineageOnlyId),
          parentWorkspaceKey: botHomeKey,
          origin: 'orchestration',
          capture: ORCHESTRATION_CAPTURE,
          taskId: 'task-lineage-only',
          createdAt: 1
        }
      ])
  })

  expect(collectAgentWorkerWorkspaces(store, [BOT.id], OWN_INSTALLATION_ID).get(BOT.id)).toEqual([
    { key: worktreeWorkspaceKey(lineageOnlyId), taskId: 'task-lineage-only' }
  ])
  expect(collectAgentWorkerWorkspaces(store, ['missing-bot'], OWN_INSTALLATION_ID).size).toBe(0)

  const disabledStore = partialRuntimeStore({
    getBots: () => [BOT],
    getRepos: () => [LOCAL_REPO],
    getSettings: () => ({ botsEnabled: false })
  })
  expect(collectAgentWorkerWorkspaces(disabledStore, [BOT.id], OWN_INSTALLATION_ID).size).toBe(0)
})

it('filters mismatched twin/removed-host lineage and keeps metadata-less twin lineage', () => {
  const otherBot = makeTestBot({
    id: 'bot-2',
    name: 'Other Bot',
    folderWorkspaceId: 'folder-other-home',
    agent: 'claude'
  })
  const botHomeKey = folderWorkspaceKey(BOT.folderWorkspaceId)
  const twinAmbiguousId = `${TWIN_LOCAL_REPO.id}::/work/twin/ambiguous-lineage`
  const twinArchivedId = `${TWIN_LOCAL_REPO.id}::/work/twin/archived-lineage`
  const twinForeignId = `${TWIN_LOCAL_REPO.id}::/work/twin/foreign-lineage`
  const twinHandedOverId = `${TWIN_LOCAL_REPO.id}::/work/twin/handed-over-lineage`
  const removedHostId = `${LOCAL_REPO.id}::/work/local/removed-host-lineage`
  const twinLineageOnlyId = `${TWIN_LOCAL_REPO.id}::/work/twin/lineage-only`

  const meta: Record<string, WorktreeMeta> = {
    [twinAmbiguousId]: worktreeMeta({
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' }
    }),
    [twinArchivedId]: worktreeMeta({
      hostId: 'local',
      archivedCheckout: { branch: 'old', archivedAt: 1 },
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' }
    }),
    [twinForeignId]: worktreeMeta({
      hostId: 'local',
      botOwner: { botId: BOT.id, installationId: 'inst-other-host', how: 'handed-over' }
    }),
    [twinHandedOverId]: worktreeMeta({
      hostId: 'local',
      botOwner: { botId: otherBot.id, installationId: OWN_INSTALLATION_ID, how: 'handed-over' }
    }),
    [removedHostId]: worktreeMeta({
      hostId: 'ssh:removed-host',
      botOwner: { botId: BOT.id, installationId: OWN_INSTALLATION_ID, how: 'created' }
    })
  }

  const workspaceLineage = workspaceLineageMap([
    {
      childWorkspaceKey: worktreeWorkspaceKey(twinAmbiguousId),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-twin-ambiguous',
      createdAt: 1
    },
    {
      childWorkspaceKey: worktreeWorkspaceKey(twinArchivedId),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-twin-archived',
      createdAt: 1
    },
    {
      childWorkspaceKey: worktreeWorkspaceKey(twinForeignId),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-twin-foreign',
      createdAt: 1
    },
    {
      childWorkspaceKey: worktreeWorkspaceKey(twinHandedOverId),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-twin-handed-over',
      createdAt: 1
    },
    {
      childWorkspaceKey: worktreeWorkspaceKey(removedHostId),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-removed-host',
      createdAt: 1
    },
    {
      childWorkspaceKey: worktreeWorkspaceKey(twinLineageOnlyId),
      parentWorkspaceKey: botHomeKey,
      origin: 'orchestration',
      capture: ORCHESTRATION_CAPTURE,
      taskId: 'task-twin-lineage-only',
      createdAt: 1
    }
  ])

  const store = partialRuntimeStore({
    getBots: () => [BOT, otherBot],
    getRepos: () => [LOCAL_REPO, TWIN_LOCAL_REPO, TWIN_SSH_REPO],
    getFolderWorkspaces: () => [
      storeFolderWorkspace({
        id: BOT.folderWorkspaceId,
        projectGroupId: 'group-1',
        folderPath: '/bots/home'
      }),
      storeFolderWorkspace({
        id: otherBot.folderWorkspaceId,
        projectGroupId: 'group-1',
        folderPath: '/bots/other-home'
      })
    ],
    getAllWorktreeMeta: () => meta,
    getWorktreeMeta: (id) => meta[id],
    getAllWorkspaceLineage: () => workspaceLineage
  })

  expect(collectAgentWorkerWorkspaces(store, [BOT.id], OWN_INSTALLATION_ID).get(BOT.id)).toEqual([
    { key: worktreeWorkspaceKey(twinLineageOnlyId), taskId: 'task-twin-lineage-only' }
  ])
})
