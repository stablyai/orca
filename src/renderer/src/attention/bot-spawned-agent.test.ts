import { afterEach, describe, expect, it, vi } from 'vitest'
import * as botCatalogSnapshot from '@/lib/bot-catalog-snapshot'
import * as botGroupCatalogSnapshot from '@/lib/bot-group-catalog-snapshot'
import { readBotWorkspacePlace } from './bot-spawned-agent'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Bot } from '../../../shared/bot-types'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceBotOwner, Worktree } from '../../../shared/worktree/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

const INST_ALPHA = 'inst-alpha'
const INST_PAIRED = 'inst-paired'
const BOT_NOVA_ID = 'bot-nova'
const BOT_REMOTE_ID = 'bot-remote'
const HOME_NOVA = 'folder-home-nova'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields read by readBotWorkspacePlace.
  return value as T
}

function makeBot(id: string, folderWorkspaceId: string, hostId: ExecutionHostId): Bot {
  return stub<Bot>({
    id,
    name: id,
    folderWorkspaceId,
    hostId
  })
}

function makeWorktree(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    instanceId: `${id}#1`,
    repoId: 'repo-demo',
    hostId: LOCAL_EXECUTION_HOST_ID,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 10,
    path: `/work/${id}`,
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: false,
    ...overrides
  }
}

function makeFolder(id: string, botOwner?: WorkspaceBotOwner): FolderWorkspace {
  return {
    id,
    projectGroupId: 'pg-demo',
    name: id,
    folderPath: `/folders/${id}`,
    connectionId: null,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 10,
    createdAt: 1,
    updatedAt: 1,
    ...(botOwner ? { botOwner } : {})
  }
}

function makeState(init: {
  worktrees?: Worktree[]
  folders?: FolderWorkspace[]
  worktreeLineageById?: AppState['worktreeLineageById']
}): { state: AppState; statuses: RuntimeStatuses } {
  const state = stub<AppState>({
    settings: { botsEnabled: true },
    ownLineageInstallationId: INST_ALPHA,
    removedRuntimeEnvironmentIds: new Set<string>(),
    worktreesByRepo: { 'repo-demo': init.worktrees ?? [] },
    folderWorkspaces: init.folders ?? [],
    worktreeLineageById: init.worktreeLineageById ?? {},
    workspaceLineageByChildKey: {},
    crossStoreLineageByStoreKey: {}
  })
  const statuses = stub<RuntimeStatuses>(
    new Map([
      [
        'env-paired',
        {
          kind: 'connected',
          status: { hostDescriptor: { installationId: INST_PAIRED } }
        }
      ]
    ])
  )
  return { state, statuses }
}

describe('readBotWorkspacePlace (desktop muting)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('classifies stamped top-level workers, their unstamped children, and paired workers as below-home, and ignores deleted-agent stamps', () => {
    const pairedHost = toRuntimeExecutionHostId('env-paired')
    vi.spyOn(botCatalogSnapshot, 'readBots').mockReturnValue([
      makeBot(BOT_NOVA_ID, HOME_NOVA, LOCAL_EXECUTION_HOST_ID),
      makeBot(BOT_REMOTE_ID, 'folder-remote-home', pairedHost)
    ])
    vi.spyOn(botGroupCatalogSnapshot, 'readBotGroups').mockReturnValue([])

    const topLevelId = 'repo-demo::/work/wt-top-level'
    const childOfTopId = 'repo-demo::/work/wt-child-of-top'
    const deadStampedId = 'repo-demo::/work/wt-dead-stamp'
    const pairedWorkerId = 'repo-demo::/work/wt-paired-worker'
    const humanId = 'repo-demo::/work/wt-human'

    const { state, statuses } = makeState({
      folders: [makeFolder(HOME_NOVA)],
      worktrees: [
        makeWorktree(topLevelId, {
          botOwner: { installationId: INST_ALPHA, botId: BOT_NOVA_ID, how: 'created' }
        }),
        makeWorktree(childOfTopId),
        makeWorktree(deadStampedId, {
          botOwner: { installationId: INST_ALPHA, botId: 'bot-deleted', how: 'created' }
        }),
        makeWorktree(pairedWorkerId, {
          hostId: pairedHost,
          botOwner: { installationId: INST_PAIRED, botId: BOT_REMOTE_ID, how: 'created' }
        }),
        makeWorktree(humanId)
      ],
      worktreeLineageById: {
        [childOfTopId]: {
          worktreeId: childOfTopId,
          worktreeInstanceId: `${childOfTopId}#1`,
          parentWorktreeId: topLevelId,
          parentWorktreeInstanceId: `${topLevelId}#1`,
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })

    expect(readBotWorkspacePlace(state, `folder:${HOME_NOVA}`, { statuses })).toBe('home')
    expect(readBotWorkspacePlace(state, topLevelId, { statuses })).toBe('below-home')
    expect(readBotWorkspacePlace(state, childOfTopId, { statuses })).toBe('below-home')
    expect(
      readBotWorkspacePlace(state, pairedWorkerId, { executionHostId: pairedHost, statuses })
    ).toBe('below-home')
    expect(readBotWorkspacePlace(state, deadStampedId, { statuses })).toBeNull()
    expect(readBotWorkspacePlace(state, humanId, { statuses })).toBeNull()
  })

  it('does not mute explicit top-level agent workspaces, their children, or top-level folders', () => {
    const pairedHost = toRuntimeExecutionHostId('env-paired')
    vi.spyOn(botCatalogSnapshot, 'readBots').mockReturnValue([
      makeBot(BOT_NOVA_ID, HOME_NOVA, LOCAL_EXECUTION_HOST_ID),
      makeBot(BOT_REMOTE_ID, 'folder-remote-home', pairedHost)
    ])
    vi.spyOn(botGroupCatalogSnapshot, 'readBotGroups').mockReturnValue([])

    const explicitTopId = 'repo-demo::/work/wt-explicit-top'
    const childOfExplicitTopId = 'repo-demo::/work/wt-child-of-explicit-top'
    const reparentedTopId = 'repo-demo::/work/wt-reparented-top'
    const pairedExplicitTopId = 'repo-demo::/work/wt-paired-explicit-top'
    const nestedChildId = 'repo-demo::/work/wt-nested-child'
    const explicitTopFolderId = 'folder-explicit-top'

    const { state, statuses } = makeState({
      folders: [
        makeFolder(HOME_NOVA),
        makeFolder(explicitTopFolderId, {
          installationId: INST_ALPHA,
          botId: BOT_NOVA_ID,
          how: 'created',
          placement: 'top-level'
        })
      ],
      worktrees: [
        makeWorktree(explicitTopId, {
          botOwner: {
            installationId: INST_ALPHA,
            botId: BOT_NOVA_ID,
            how: 'created',
            placement: 'top-level'
          }
        }),
        makeWorktree(childOfExplicitTopId),
        makeWorktree(reparentedTopId, {
          botOwner: {
            installationId: INST_ALPHA,
            botId: BOT_NOVA_ID,
            how: 'created',
            placement: 'top-level'
          }
        }),
        makeWorktree(pairedExplicitTopId, {
          hostId: pairedHost,
          botOwner: {
            installationId: INST_PAIRED,
            botId: BOT_REMOTE_ID,
            how: 'created',
            placement: 'top-level'
          }
        }),
        makeWorktree(nestedChildId, {
          botOwner: { installationId: INST_ALPHA, botId: BOT_NOVA_ID, how: 'created' }
        })
      ],
      worktreeLineageById: {
        [childOfExplicitTopId]: {
          worktreeId: childOfExplicitTopId,
          worktreeInstanceId: `${childOfExplicitTopId}#1`,
          parentWorktreeId: explicitTopId,
          parentWorktreeInstanceId: `${explicitTopId}#1`,
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        },
        [reparentedTopId]: {
          worktreeId: reparentedTopId,
          worktreeInstanceId: `${reparentedTopId}#1`,
          parentWorktreeId: nestedChildId,
          parentWorktreeInstanceId: `${nestedChildId}#1`,
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })

    expect(readBotWorkspacePlace(state, explicitTopId, { statuses })).toBeNull()
    expect(readBotWorkspacePlace(state, childOfExplicitTopId, { statuses })).toBeNull()
    expect(readBotWorkspacePlace(state, reparentedTopId, { statuses })).toBeNull()
    expect(
      readBotWorkspacePlace(state, pairedExplicitTopId, { executionHostId: pairedHost, statuses })
    ).toBeNull()
    expect(readBotWorkspacePlace(state, `folder:${explicitTopFolderId}`, { statuses })).toBeNull()
    expect(readBotWorkspacePlace(state, nestedChildId, { statuses })).toBe('below-home')
  })
})
