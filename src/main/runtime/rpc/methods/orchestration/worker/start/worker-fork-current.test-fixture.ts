import { randomUUID } from 'node:crypto'
import { expect, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { isRecord } from '#shared/validation/record'
import * as codexThreadArchive from '../../../../../../codex/history/archive/codex-thread-archive'
import * as codexThreadName from '../../../../../../codex/history/archive/codex-thread-name'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { StructuredAgentRegistry } from '../../../../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../../../../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { PI_RPC_AGENT } from '../../../../../../pi/rpc-agent-definition'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { WorkspaceLookupsPart } from '../../../../../workspaces/catalog/workspace-lookups-part'
import type { RpcRequest, RpcResponse } from '../../../../core'
import { RpcDispatcher } from '../../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import type { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { Store } from '../../../../../../persistence/loading-store/store'

export const COORD_SESSION = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
export const PARENT_SESSION = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
export const OTHER_SESSION = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
export const WORKSPACE_ID = HOST_TEST_LOCATION.workspaceId
const PARENT_HOME = { variable: 'CODEX_HOME', path: '/fixture/codex-original' } as const
export const SWITCHED_HOME = { variable: 'CODEX_HOME', path: '/fixture/codex-switched' } as const
export const PTY_WORKER_PANE_KEY = 'tab_pty_worker:cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const REAL_DATE_NOW = Date.now

export function sessionCaller(
  sessionId: ReturnType<typeof testOrcaSessionId>
): OrchestrationSessionCaller {
  return {
    sessionId,
    orcaSessionId: sessionId,
    address: formatOrcaSessionAddress(sessionId),
    terminalHandle: null,
    paneKey: null,
    workspaceId: WORKSPACE_ID
  }
}

type ManagedWorkspace = Awaited<ReturnType<WorkspaceLookupsPart['showManagedTerminalWorkspace']>>
type ProjectLaunchContext = Awaited<ReturnType<WorkspaceLookupsPart['detectProjectLaunchContext']>>

function createRealStore(permissionMode: 'ask' | 'full-access' = 'full-access'): Store {
  return new Store({
    serializedState: JSON.stringify({
      settings: {
        agentLaunchMode: 'terminal',
        nativeChatPermissionMode: permissionMode,
        nativeChatProviders: { codex: true, claude: true, pi: true }
      }
    })
  })
}

export function assertOkReceipt(response: RpcResponse): Record<string, unknown> {
  if (!response.ok || !isRecord(response.result)) {
    throw new Error(`Expected ok RPC response, got: ${JSON.stringify(response)}`)
  }
  return response.result
}

export function assertRpcError(response: RpcResponse): {
  code: string
  message: string
  data?: unknown
} {
  if (response.ok) {
    throw new Error(`Expected error RPC response, got ok: ${JSON.stringify(response.result)}`)
  }
  return response.error
}

export async function setupForkCurrentScenario(
  deps: {
    harness: ReturnType<typeof createOrchestrationRpcHarness>
    createdSessionIds: string[]
    onRig: (rig: QueuedMessageTestRig) => void
  },
  options: {
    parentProvider?: 'codex' | 'pi'
    parentPermission?: 'ask' | 'full-access'
    globalPermission?: 'ask' | 'full-access'
    withProviderHandle?: boolean
    withSwitchedHome?: boolean
    maxDepth?: number
    copyDelayMs?: number
    copyConversation?: (input: {
      providerSessionId: string
      accountHome: unknown
      identity: { sessionId: string }
      checkpoint?: unknown
      targetSessionId?: string
    }) => Promise<{ sessionId: string; filePath?: string }>
  } = {}
) {
  const clockOffset = HOST_TEST_NOW - REAL_DATE_NOW()
  vi.spyOn(Date, 'now').mockImplementation(() => REAL_DATE_NOW() + clockOffset)
  vi.spyOn(codexThreadArchive, 'archiveCodexThreadSoon').mockImplementation(() => {})
  vi.spyOn(codexThreadName, 'nameCodexThread').mockResolvedValue(undefined)
  const provider = options.parentProvider ?? 'codex'
  const copyCalls: {
    providerSessionId: string
    accountHome: unknown
    sourceSessionId: string
    checkpoint: unknown
    targetSessionId: string | undefined
  }[] = []
  let copySequence = 0
  const baseAgents = claudeAndCodexDeclared()
  const agents = new StructuredAgentRegistry([
    ...baseAgents.registrations(),
    {
      definition: PI_RPC_AGENT,
      adapter: baseAgents.registration('codex')!.adapter
    }
  ])
  const current = await createQueuedMessageTestRig({
    sessionId: PARENT_SESSION,
    restartable: true,
    acquiredAccountHome: options.withSwitchedHome ? () => SWITCHED_HOME : undefined,
    attach: {
      agent: provider,
      provider,
      accountHome:
        provider === 'pi' ? { variable: 'PI_CODING_AGENT_DIR', path: '/fixture/pi' } : PARENT_HOME,
      options: { model: 'gpt-5.4', effort: 'high' },
      launchArgs: ['--profile', 'work-profile'],
      ...(options.withProviderHandle === false || provider === 'pi'
        ? { providerHandle: undefined }
        : { providerHandle: { kind: 'codex', threadId: HOST_TEST_THREAD } })
    },
    hostDeps: {
      agents,
      resolveWorkspacePath: async () => '/work/project'
    },
    wrapAdapter: (adapter) => ({
      ...adapter,
      copyConversation: async (input) => {
        copyCalls.push({
          providerSessionId: input.providerSessionId,
          accountHome: input.accountHome,
          sourceSessionId: input.identity.sessionId,
          checkpoint: input.checkpoint,
          targetSessionId: input.targetSessionId
        })
        if (options.copyDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.copyDelayMs))
        }
        if (options.copyConversation) {
          return options.copyConversation(input)
        }
        copySequence += 1
        return { sessionId: `forked-thread-${copySequence}` }
      }
    })
  })
  deps.onRig(current)
  if (options.withProviderHandle === false) {
    const existing = current.store.requireWritableRecord(PARENT_SESSION)
    existing.providerHandleChain = []
  } else if (options.withSwitchedHome) {
    const turnOp = await current.workingSend()
    await current.settleAccepted(turnOp, 'parent-turn-1')
  }
  if (options.parentPermission) {
    const existing = current.store.requireWritableRecord(PARENT_SESSION)
    existing.permissionMode = options.parentPermission
  }
  for (const sessionId of [COORD_SESSION, OTHER_SESSION]) {
    const attached = await current.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        accountHome: PARENT_HOME,
        providerHandle: undefined
      })
    )
    expect(attached).toMatchObject({ ok: true })
  }
  setStructuredAgentSessionHost(current.host)

  const store = createRealStore(options.globalPermission ?? 'full-access')
  const { db, runtime } = deps.harness.setup(false, store)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: true
  })
  vi.spyOn(runtime.parts.chats, 'publishStructuredAgentSessionTab').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
  const gitInfo = {
    path: '/work/project',
    head: 'abc',
    branch: 'main',
    isBare: false,
    isMainWorktree: true
  }
  const workspaceStub: ManagedWorkspace = {
    id: WORKSPACE_ID,
    repoId: 'repo-1',
    displayName: 'project',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...gitInfo,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: gitInfo
  }
  vi.spyOn(runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(workspaceStub)
  const launchContextStub: ProjectLaunchContext = {
    workspaceKind: 'git-worktree',
    agents: ['codex', 'claude', 'pi'],
    executionContext: {
      kind: 'host',
      projectRuntime: {
        status: 'resolved',
        runtime: {
          kind: 'local-host',
          hostPlatform: process.platform,
          projectId: 'repo-1',
          reason: 'non-windows',
          cacheKey: 'local-host:repo-1'
        }
      }
    }
  }
  vi.spyOn(runtime.parts.catalog, 'detectProjectLaunchContext').mockResolvedValue(launchContextStub)
  vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
  if (options.maxDepth !== undefined) {
    vi.spyOn(runtime.parts.orchestration, 'getNestedWorkerMaxDepth').mockReturnValue(
      options.maxDepth
    )
  }

  const run = db.runs.createRun({
    objective: 'Investigate flaky parser failure',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORD_SESSION
  })
  const parentTask = db.tasks.createTask({
    spec: 'Trace parser failure',
    runId: run.id
  })
  const parentStarted = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: COORD_SESSION },
    maxDepth: options.maxDepth ?? 3,
    taskId: parentTask.id,
    startOptions: { agent: provider }
  })
  const parentIdentity = structuredWorkerIdentities.register({
    handle: mintStructuredWorkerHandle(),
    sessionId: PARENT_SESSION,
    agent: provider,
    paneKey: mintStructuredWorkerPaneKey(PARENT_SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(PARENT_SESSION),
    worktreeId: WORKSPACE_ID,
    hostScope: { kind: 'local', hostId: 'local' }
  })
  deps.createdSessionIds.push(PARENT_SESSION)
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: parentStarted.dispatch.id,
    handle: parentIdentity.handle,
    paneKey: parentIdentity.paneKey,
    processIncarnation: parentIdentity.processIncarnation,
    hostScope: JSON.stringify(parentIdentity.hostScope),
    worktreeId: WORKSPACE_ID,
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'created'
  })
  db.workerDispatches.markWorkerDispatchReady(parentStarted.dispatch.id)

  current.dispatch.mockResolvedValue({
    state: 'accepted',
    providerIdentity: {
      provider: 'codex',
      threadId: 'forked-thread-1',
      turnId: 'child-turn-1',
      ordinal: 0
    }
  })

  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })

  const dispatchRpc = (
    method: string,
    params: Record<string, unknown>,
    opts: {
      orchestrationCaller?: OrchestrationSessionCaller
      orchestrationRequestId?: string
    } = {}
  ) => {
    const request: RpcRequest = {
      id: `rpc_${randomUUID()}`,
      authToken: 'test-token',
      method,
      params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      ...(opts.orchestrationCaller
        ? {
            orchestrationCompatibilityEvidence: {
              agentSessionId: opts.orchestrationCaller.sessionId
            }
          }
        : {}),
      ...(opts.orchestrationRequestId
        ? { orchestrationRequestId: opts.orchestrationRequestId }
        : {})
    }
    return dispatcher.dispatch(request)
  }

  return {
    current,
    db,
    runtime,
    run,
    parentTask,
    parentDispatch: parentStarted.dispatch,
    parentHandle: parentIdentity.handle,
    parentCaller: sessionCaller(PARENT_SESSION),
    coordCaller: sessionCaller(COORD_SESSION),
    otherCaller: sessionCaller(OTHER_SESSION),
    copyCalls,
    dispatchRpc
  }
}
