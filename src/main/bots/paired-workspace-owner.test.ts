import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { WorktreeCreate } from '../../shared/rpc-contract/workspaces/worktree-create-params'
import { CrossStoreParentRefSchema } from '../../shared/rpc-contract/workspaces/cross-store-parent-params'
import { FederationAttachStartParams } from '../../shared/rpc-contract/orchestration/orchestration-federation-start-params'
import { buildManagedWorktreeCreateArgs } from '../runtime/rpc/methods/workspaces/worktree-create-args'
import { WORKTREE_SET_METHOD } from '../runtime/rpc/methods/workspaces/worktree-set-method'
import { BOT_TAKE_OVER_METHOD } from '../runtime/rpc/methods/bots-take-over'
import { prepareWorkerStart } from '../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { resolveWorkerWorktreeCreationTarget } from '../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import { resolveRemoteOwnedWorktreeLinkage } from '../runtime/orchestration/federation/cross-machine-child-parent'
import {
  federatedAttachParent,
  resolveFederatedChildParent
} from '../runtime/orchestration/legacy-remote-home/federated-worker-child-parent'
import { launchFederatedWorkerAgent } from '../runtime/orchestration/legacy-remote/federated-worker-agent-launch'
import { BotWorktreeLineageController } from '../runtime/workspaces/lineage/runtime-bot-worktree-lineage-controller'
import * as hostDescriptor from '../runtime/hosts/platform-probe/host-descriptor'
import * as botChatSession from './bot-chat-session'
import { makeTestBot } from './bot.test-fixture'
import type { WorkspaceBotOwner } from '../../shared/worktree/types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../runtime/workspaces/catalog/runtime-worktree-path-identity'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'

const INST_ALPHA = 'inst-alpha'
const INST_BETA = 'inst-beta'
const BOT_NOVA_ID = 'bot-nova'
const HOME_NOVA = 'folder-home-nova'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the members exercised by the unit under test.
  return value as T
}

function makeFolder(id: string): FolderWorkspace {
  return {
    id,
    projectGroupId: 'pg-demo',
    name: id,
    folderPath: `/folders/${id}`,
    connectionId: null,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 10,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeWorktreeRow(id: string, overrides: Partial<ResolvedWorktree> = {}): ResolvedWorktree {
  const [repoId = 'repo-demo', path = `/work/${id}`] = id.includes('::')
    ? id.split('::')
    : ['repo-demo', `/work/${id}`]
  return {
    id,
    repoId,
    path,
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: false,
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
    hostId: 'local',
    instanceId: `${id}#1`,
    lineage: null,
    parentWorktreeId: null,
    childWorktreeIds: [],
    git: { path, head: 'abc123', branch: 'main', isBare: false, isMainWorktree: false },
    ...overrides
  }
}

function makeMeta(id: string, overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    instanceId: `${id}#1`,
    ...overrides
  }
}

describe('paired-server durable workspace botOwner forwarding', () => {
  it('enforces paired-only botOwner on worktree.create, normalizes how=created, and carries top-level placement', () => {
    const parsedCreate = WorktreeCreate.parse({
      repo: 'repo-demo',
      botOwner: { installationId: INST_BETA, botId: BOT_NOVA_ID, how: 'handed-over' }
    })
    expect(buildManagedWorktreeCreateArgs(parsedCreate, {}).botOwner).toBeUndefined()
    expect(
      buildManagedWorktreeCreateArgs(parsedCreate, {}, { pairedDeviceId: 'dev-peer' }).botOwner
    ).toEqual({
      installationId: INST_BETA,
      botId: BOT_NOVA_ID,
      how: 'created'
    })

    const parsedTopLevelCreate = WorktreeCreate.parse({
      repo: 'repo-demo',
      noParent: true,
      botOwner: {
        installationId: INST_BETA,
        botId: BOT_NOVA_ID,
        how: 'created',
        placement: 'top-level'
      }
    })
    expect(
      buildManagedWorktreeCreateArgs(parsedTopLevelCreate, {}, { pairedDeviceId: 'dev-peer' })
        .botOwner
    ).toEqual({
      installationId: INST_BETA,
      botId: BOT_NOVA_ID,
      how: 'created',
      placement: 'top-level'
    })
  })

  it('forwards botOwner on paired worker-start (new-child and new-top-level), blocks non-peer spoofing, and inherits on headless servers', async () => {
    const stamp: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'created'
    }
    const topLevelStamp: WorkspaceBotOwner = { ...stamp, placement: 'top-level' }
    const crossStoreParent = {
      installationId: INST_ALPHA,
      workspaceKey: folderWorkspaceKey(HOME_NOVA),
      instanceId: HOME_NOVA,
      botOwned: true as const
    }
    vi.spyOn(hostDescriptor, 'readCallerStoreInstallationId').mockResolvedValue(INST_ALPHA)

    const resolveActorBotOwner = vi.fn(async () => stamp)
    const resolveCallerParentForAnotherStore = vi.fn(async () => ({
      parent: crossStoreParent,
      source: 'caller-terminal' as const,
      botOwner: stamp
    }))
    const mockRuntime = stub<Parameters<typeof resolveRemoteOwnedWorktreeLinkage>[0]>({
      showTerminal: async () => ({ worktreeId: `folder:${HOME_NOVA}` }),
      getOrchestrationDispatchAuthority: () => ({
        resolveSessionWorkspaceKey: () => `folder:${HOME_NOVA}`
      }),
      resolveCallerParentForAnotherStore,
      resolveActorBotOwner,
      getRuntimeId: () => 'rt-alpha'
    })

    expect(
      await resolveRemoteOwnedWorktreeLinkage(
        mockRuntime,
        'new-child',
        'orca_session_id:sess-nova',
        undefined
      )
    ).toEqual({ crossStoreParent, botOwner: stamp })
    expect(resolveCallerParentForAnotherStore).toHaveBeenCalledWith(
      { envParentWorkspace: `id:folder:${HOME_NOVA}`, callerAgentSessionId: 'sess-nova' },
      INST_ALPHA
    )

    expect(
      await resolveRemoteOwnedWorktreeLinkage(
        mockRuntime,
        'new-top-level',
        'orca_session_id:sess-nova',
        undefined
      )
    ).toEqual({ botOwner: stamp })
    expect(resolveActorBotOwner).toHaveBeenCalledWith(`folder:${HOME_NOVA}`, 'sess-nova')

    await expect(
      prepareWorkerStart(
        stub({
          from: 'term-1',
          spec: 'do work',
          worktree: 'new-top-level',
          repo: 'repo-demo',
          botOwner: stamp
        }),
        stub({ runtime: {}, orchestrationCaller: undefined })
      )
    ).rejects.toThrow(/Only the paired Orca/)

    expect(
      await resolveWorkerWorktreeCreationTarget({
        runtime: stub({ showManagedWorktree: vi.fn() }),
        requestedWorktree: 'new-top-level',
        repo: 'repo-demo',
        callerWorktreeId: 'peer',
        botOwner: { ...stamp, how: 'handed-over' }
      })
    ).toEqual({ repoSelector: 'repo-demo', botOwner: topLevelStamp })

    expect(
      await resolveWorkerWorktreeCreationTarget({
        runtime: stub({ showManagedWorktree: vi.fn() }),
        requestedWorktree: 'new-child',
        repo: 'repo-demo',
        callerWorktreeId: 'peer',
        crossStoreParent,
        botOwner: stamp
      })
    ).toEqual({ repoSelector: 'repo-demo', crossStoreParent, botOwner: stamp })

    // Headless paired server with zero local bots inherits remote botOwner onto sub-workers.
    const remoteWorkerId = 'repo-demo::/work/wt-remote-worker'
    const headlessStore = stub<RuntimeStore>({
      getBots: () => [],
      getFolderWorkspace: () => undefined,
      getFolderWorkspaces: () => [],
      getWorktreeMeta: (id: string) =>
        id === remoteWorkerId ? makeMeta(remoteWorkerId, { botOwner: stamp }) : undefined
    })
    const headlessController = new BotWorktreeLineageController({
      getStore: () => headlessStore,
      getDb: () => null,
      resolveWorkspace: async () => ({
        kind: 'worktree',
        worktree: makeWorktreeRow(remoteWorkerId, { botOwner: stamp })
      }),
      showTerminal: async () => ({ worktreeId: remoteWorkerId }),
      getSessionWorkspaceKey: async () => {
        throw new Error('unused')
      }
    })
    vi.spyOn(headlessController, 'readStoreInstallationId').mockResolvedValue(INST_BETA)
    const subWorkerRes = await headlessController.resolveCreate({
      noParent: true,
      callerTerminalHandle: 'term-remote-worker'
    })
    expect(subWorkerRes.kind).toBe('none')
    expect(subWorkerRes.botOwner).toEqual(topLevelStamp)
  })

  it('stamps handed-over on paired servers via worktree.set and enforces paired-only handed-over', async () => {
    const targetId = 'repo-demo::/work/wt-paired-handed'
    const remoteCalls: unknown[][] = []
    const localUpdates: unknown[][] = []
    const runtime = {
      bots: {
        assertEnabled: () => {},
        list: () => [makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })],
        update: vi.fn(async () => {})
      },
      readStoreInstallationId: async () => INST_ALPHA,
      resolveOrchestrationWorkerServer: vi.fn(async () => ({ id: 'env-paired' })),
      callOrchestrationWorkerServer: vi.fn(async (...args: unknown[]) => {
        remoteCalls.push(args)
        return {}
      }),
      updateManagedWorktreeMeta: vi.fn(async (...args: unknown[]) => {
        localUpdates.push(args)
        return makeWorktreeRow(targetId)
      }),
      getUIState: () => ({ workspaceStatuses: [] })
    }
    vi.spyOn(botChatSession, 'runtimeBotChats').mockReturnValue(
      stub({
        sendToChat: vi.fn(async () => ({
          sessionId: 'sess-home-1',
          outcome: { kind: 'sent' },
          fingerprint: 'fp-1'
        }))
      })
    )

    await BOT_TAKE_OVER_METHOD.handler(
      {
        botId: BOT_NOVA_ID,
        chat: 'home',
        takeOver: {
          workspace: { id: targetId, name: 'Paired Handed', environment: 'env-paired' },
          agents: []
        }
      },
      stub({ runtime, callerScope: { kind: 'owner' } })
    )
    expect(localUpdates).toHaveLength(0)
    expect(remoteCalls).toEqual([
      [
        'env-paired',
        'worktree.set',
        {
          worktree: `id:${targetId}`,
          botOwner: { installationId: INST_ALPHA, botId: BOT_NOVA_ID, how: 'handed-over' }
        },
        5_000
      ]
    ])

    await WORKTREE_SET_METHOD.handler(
      {
        worktree: `id:${targetId}`,
        botOwner: { installationId: INST_BETA, botId: BOT_NOVA_ID, how: 'handed-over' }
      },
      stub({ runtime, callerScope: { kind: 'owner' } })
    )
    expect(localUpdates[0]?.[1]).toEqual({})

    localUpdates.length = 0
    await WORKTREE_SET_METHOD.handler(
      {
        worktree: `id:${targetId}`,
        botOwner: { installationId: INST_BETA, botId: BOT_NOVA_ID, how: 'created' }
      },
      stub({ runtime, callerScope: { kind: 'owner' }, pairedDeviceId: 'dev-peer' })
    )
    expect(localUpdates[0]?.[1]).toEqual({})

    localUpdates.length = 0
    await WORKTREE_SET_METHOD.handler(
      {
        worktree: `id:${targetId}`,
        botOwner: { installationId: INST_BETA, botId: BOT_NOVA_ID, how: 'handed-over' }
      },
      stub({ runtime, callerScope: { kind: 'owner' }, pairedDeviceId: 'dev-peer' })
    )
    expect(localUpdates[0]?.[1]).toEqual({
      handedOverBotOwner: { installationId: INST_BETA, botId: BOT_NOVA_ID, how: 'handed-over' }
    })
  })

  it('forwards botOwner with placement in legacy federation for new-top-level (worker and home) and stays compatible with older servers', async () => {
    const stamp: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'created'
    }
    const topLevelStamp: WorkspaceBotOwner = { ...stamp, placement: 'top-level' }
    const crossStoreParent = {
      installationId: INST_ALPHA,
      workspaceKey: folderWorkspaceKey(HOME_NOVA),
      instanceId: HOME_NOVA,
      botOwned: true as const
    }

    // Legacy federation new-top-level started from a bot's worker workspace or home forwards top-level botOwner without nesting.
    const workerWorktreeId = 'repo-demo::/work/wt-worker-caller'
    const resolveCallerParentForAnotherStore = vi.fn()
    const resolvedFromWorker = await resolveFederatedChildParent({
      runtime: stub({
        bots: {
          list: () => [makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })]
        },
        showTerminal: async () => ({ worktreeId: workerWorktreeId }),
        getOrchestrationDispatchAuthority: () => ({}),
        showManagedWorktree: async () => makeWorktreeRow(workerWorktreeId),
        resolveCallerParentForAnotherStore,
        resolveActorBotOwner: vi.fn(async (id: string) =>
          id === workerWorktreeId ? stamp : undefined
        ),
        getRuntimeId: () => 'rt-alpha'
      }),
      worktree: 'new-top-level',
      from: 'term-worker',
      callerSession: undefined,
      serverCapabilities: ['worktree.lineage.crossMachine'],
      serverName: 'box-b'
    })
    expect(resolvedFromWorker).toEqual({ botOwner: topLevelStamp })
    expect(federatedAttachParent(resolvedFromWorker)).toEqual({ botOwner: topLevelStamp })

    const resolvedFromHome = await resolveFederatedChildParent({
      runtime: stub({
        bots: {
          list: () => [makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })]
        },
        showTerminal: async () => ({ worktreeId: `folder:${HOME_NOVA}` }),
        getOrchestrationDispatchAuthority: () => ({
          resolveSessionWorkspaceKey: () => `folder:${HOME_NOVA}`
        }),
        showManagedWorktree: vi.fn(),
        resolveCallerParentForAnotherStore,
        resolveActorBotOwner: vi.fn(async () => stamp),
        getRuntimeId: () => 'rt-alpha'
      }),
      worktree: 'new-top-level',
      from: 'orca_session_id:sess-nova',
      callerSession: undefined,
      serverCapabilities: ['worktree.lineage.crossMachine'],
      serverName: 'box-b'
    })
    expect(resolvedFromHome).toEqual({ botOwner: topLevelStamp })
    expect(resolveCallerParentForAnotherStore).not.toHaveBeenCalled()

    const parsedTopLevelAttach = FederationAttachStartParams.parse({
      runId: 'run-1',
      taskId: 'task-1',
      dispatchId: 'disp-1',
      taskSpec: 'run tests',
      protocolVersion: 3,
      worktree: 'new-top-level',
      agent: 'codex',
      repo: 'repo-demo',
      ...federatedAttachParent(resolvedFromWorker)
    })
    expect(parsedTopLevelAttach.botOwner).toEqual(topLevelStamp)

    const attach = federatedAttachParent({
      crossStoreParent,
      crossStoreParentInferredFrom: 'orchestration-context',
      botOwner: stamp
    })
    expect(attach).toEqual({
      crossStoreParent,
      crossStoreParentInferredFrom: 'orchestration-context',
      botOwner: stamp
    })
    const parsedAttach = FederationAttachStartParams.parse({
      runId: 'run-1',
      taskId: 'task-1',
      dispatchId: 'disp-1',
      taskSpec: 'run tests',
      protocolVersion: 3,
      worktree: 'new-child',
      agent: 'codex',
      repo: 'repo-demo',
      ...attach
    })
    expect(parsedAttach.botOwner).toEqual(stamp)

    // Older servers without placement strip the new field while keeping installationId/botId/how.
    const oldBotOwnerSchema = z.object({
      installationId: z.string().min(1),
      botId: z.string().min(1),
      how: z.enum(['created', 'handed-over'])
    })
    expect(oldBotOwnerSchema.parse(topLevelStamp)).toEqual(stamp)

    // Older servers strip unknown botOwner while preserving crossStoreParent.botOwned.
    const oldServerSchema = z.object({
      repo: z.string().min(1),
      crossStoreParent: CrossStoreParentRefSchema.optional()
    })
    const parsedByOldServer = oldServerSchema.parse({
      repo: 'repo-demo',
      crossStoreParent,
      botOwner: stamp
    })
    expect('botOwner' in parsedByOldServer).toBe(false)
    expect(parsedByOldServer.crossStoreParent?.botOwned).toBe(true)

    // resolveCallerParentForAnotherStore returns botOwner alongside parent for a bot home.
    const homeNova = makeFolder(HOME_NOVA)
    const store = stub<RuntimeStore>({
      getBots: () => [makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })],
      getFolderWorkspace: (id: string) => (id === HOME_NOVA ? homeNova : undefined),
      getFolderWorkspaces: () => [homeNova]
    })
    const controller = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async () => ({ kind: 'folder', folder: homeNova, hostId: 'local' }),
      showTerminal: async () => ({ worktreeId: `folder:${HOME_NOVA}` }),
      getSessionWorkspaceKey: async () => `folder:${HOME_NOVA}`
    })
    vi.spyOn(controller, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)
    const resolved = await controller.resolveCallerParentForAnotherStore(
      { envParentWorkspace: `id:folder:${HOME_NOVA}` },
      INST_ALPHA
    )
    expect('reason' in resolved).toBe(false)
    if (!('reason' in resolved)) {
      expect(resolved.botOwner).toEqual(stamp)
    }

    // Paired federated worker launch stamps orchestrationProvenance and preserves top-level botOwner on create.
    const createManagedWorktree = vi.fn(async (args: Record<string, unknown>) => ({
      worktree: makeWorktreeRow('repo-demo::/work/wt-fed-top'),
      startupTerminal: { handle: 'term-fed-1', id: 'term-fed-1' },
      received: args
    }))
    await launchFederatedWorkerAgent({
      runtime: stub({
        showRepo: async () => ({ id: 'repo-demo', displayName: 'Demo', path: '/repos/demo' }),
        createManagedWorktree,
        listTerminals: async () => ({ terminals: [] }),
        getStore: () => null
      }),
      db: stub({ recordRemoteAttachmentStage: vi.fn() }),
      params: { ...parsedTopLevelAttach, name: 'fed-top-ws' },
      agent: 'codex',
      launchPreferences: undefined,
      setupSource: 'federation',
      effects: [],
      onSetup: vi.fn(),
      onStage: vi.fn()
    })
    expect(createManagedWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        botOwner: topLevelStamp,
        orchestrationProvenance: { taskId: 'task-1', orchestrationRunId: 'run-1' },
        lineage: { noParent: true }
      })
    )
  })

  it("stamps the creating bot chat on a server's workspace, and the server keeps it", async () => {
    const homeNova = makeFolder(HOME_NOVA)
    const store = stub<RuntimeStore>({
      getBots: () => [makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })],
      getFolderWorkspace: (id: string) => (id === HOME_NOVA ? homeNova : undefined),
      getFolderWorkspaces: () => [homeNova]
    })
    const controller = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async () => ({ kind: 'folder', folder: homeNova, hostId: 'local' }),
      showTerminal: async () => ({ worktreeId: `folder:${HOME_NOVA}` }),
      getSessionWorkspaceKey: async () => `folder:${HOME_NOVA}`,
      // A /clear successor's chat is its lineage root.
      chatOfSession: async (sessionId) => (sessionId === 'sess-side-2' ? 'sess-side' : sessionId)
    })
    vi.spyOn(controller, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)
    const resolved = await controller.resolveCallerParentForAnotherStore(
      { callerAgentSessionId: 'sess-side-2' },
      INST_ALPHA
    )
    const stamp = { installationId: INST_ALPHA, botId: BOT_NOVA_ID, how: 'created' as const }
    expect(resolved).toMatchObject({ botOwner: { ...stamp, chatId: 'sess-side' } })

    const create = WorktreeCreate.parse({
      repo: 'repo-demo',
      botOwner: { ...stamp, chatId: 'sess-side' }
    })
    expect(
      buildManagedWorktreeCreateArgs(create, {}, { pairedDeviceId: 'dev-peer' }).botOwner
    ).toEqual({ ...stamp, chatId: 'sess-side' })
  })
})
