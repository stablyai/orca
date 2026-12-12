import { vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Bot } from '../../../../../../../shared/bot-types'
import type { GlobalSettings } from '../../../../../../../shared/settings/global-settings-types'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  workerIncarnation,
  workerPaneKey
} from '../release/worker-release.test-fixture'

export const BOT_SESSION = testOrcaSessionId('7d2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8e')
export const CLEARED_BOT_SESSION = testOrcaSessionId('8e3f5b2c-0d4a-4f9b-9c23-4a5b6c7d8e9f')
export const AUTO_SESSION = testOrcaSessionId('9a4b6c3d-1e5f-4a0c-8d34-5b6c7d8e9f0a')
export const BOT_ADDRESS = formatOrcaSessionAddress(BOT_SESSION)
export const AUTO_ADDRESS = formatOrcaSessionAddress(AUTO_SESSION)
export const BOT_FOLDER_ID = 'bot-home-1'
export const BOT_WORKSPACE = folderWorkspaceKey(BOT_FOLDER_ID)
export const WORKER_WORKSPACE = 'repo::worktree'
export const PARENT_PANE_KEY = 'tab_parent:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
export const PARENT_INCARNATION = 'pty-parent:22222222-2222-4222-8222-222222222222'

export type BotHarnessOptions = {
  bot: Bot
  sessionId?: typeof BOT_SESSION
  sessionProvider?: Bot['agent']
  settings?: Partial<
    Pick<
      GlobalSettings,
      'nativeChatSessionOptions' | 'nativeChatPermissionMode' | 'agentLaunchChoices'
    >
  >
  supportFor?: (target: string | { repo: string }, agent: string) => boolean
  automations?: ReturnType<
    ReturnType<typeof createWorkerReleaseFixture>['runtime']['listAutomationsForScope']
  >['automations']
  runsByAutomation?: Map<string, { chatSessionId?: string | null }[]>
  clearedToProvider?: Bot['agent']
  withoutHost?: boolean
}

export async function withBotHarness<T>(
  args: BotHarnessOptions,
  fn: (h: {
    db: ReturnType<typeof createWorkerReleaseFixture>['db']
    runtime: ReturnType<typeof createWorkerReleaseFixture>['runtime']
    caller: OrchestrationSessionCaller
    createdWorkers: () => AgentSessionRecord[]
  }) => Promise<T>
): Promise<T> {
  const { db, runtime } = createWorkerReleaseFixture()
  const origAuthority = OrcaRuntimeService.prototype.getOrchestrationDispatchAuthority.bind(runtime)
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_coord'
      ? coordinatorPaneKey
      : handle === 'term_worker'
        ? workerPaneKey
        : handle === 'term_parent'
          ? PARENT_PANE_KEY
          : null
  )
  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) =>
    handle === 'term_parent' || handle === 'term_worker'
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only authority fields read by resolveOrchestrationCaller and bindTerminal.
        ({
          terminalHandle: handle,
          paneKey: handle === 'term_parent' ? PARENT_PANE_KEY : workerPaneKey,
          processIncarnation: handle === 'term_parent' ? PARENT_INCARNATION : workerIncarnation,
          hostScope: { kind: 'local', hostId: 'local' }
        } as never)
      : origAuthority(handle)
  )
  vi.spyOn(runtime, 'waitForFreshWorkerComposer').mockImplementation(async (handle) => ({
    handle,
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  }))
  const activeSession = args.sessionId ?? BOT_SESSION
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: activeSession }))
  const botRecord: AgentSessionRecord = {
    ...base,
    provider: args.sessionProvider ?? args.bot.agent,
    location: { ...base.location, workspaceId: BOT_WORKSPACE, workspaceKind: 'folder' },
    permissionMode: args.bot.permissionMode ?? 'ask',
    ...(args.clearedToProvider
      ? {
          conversationCommand: {
            command: 'clear',
            state: 'completed',
            phase: 'committed',
            operationId: 'op-clear',
            callerKey: 'test',
            replacementSessionId: CLEARED_BOT_SESSION
          }
        }
      : {})
  }
  const records = new Map<string, AgentSessionRecord>([[activeSession, botRecord]])
  if (args.clearedToProvider) {
    const nextBase = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: CLEARED_BOT_SESSION })
    )
    records.set(CLEARED_BOT_SESSION, {
      ...nextBase,
      provider: args.clearedToProvider,
      location: botRecord.location,
      permissionMode: botRecord.permissionMode
    })
  }
  const caller: OrchestrationSessionCaller = {
    address: formatOrcaSessionAddress(activeSession),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: activeSession,
    sessionId: activeSession,
    workspaceId: BOT_WORKSPACE
  }
  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([args.bot])
  vi.spyOn(runtime.botWork, 'turnOf').mockResolvedValue(null)
  vi.spyOn(runtime.botWork, 'started').mockResolvedValue()
  vi.spyOn(runtime, 'publishStructuredAgentSessionTab').mockResolvedValue()
  vi.spyOn(runtime, 'listAutomationsForScope').mockReturnValue({
    automations: args.automations ?? [],
    items: []
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only chatSessionId read by automation session lookup.
  vi.spyOn(runtime, 'listAutomationRunsByAutomation').mockReturnValue(
    (args.runsByAutomation ?? new Map()) as never
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker and chat seeding.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({
      ...args.settings,
      nativeChatProviders: {
        claude: true,
        codex: true,
        opencode: true,
        dsh: true,
        'qoder-cn': true
      }
    })
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: new-worktree test reads only repo id and path.
  vi.spyOn(runtime, 'showRepo').mockResolvedValue({ id: 'repo', path: '/tmp/repo' } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: new-worktree test reads only id, repoId, and path.
  vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue({
    id: WORKER_WORKSPACE,
    repoId: 'repo',
    path: '/tmp/worktree'
  } as never)
  vi.spyOn(runtime, 'listManagedWorktrees').mockResolvedValue({
    worktrees: [],
    totalCount: 0,
    truncated: false
  })
  vi.spyOn(runtime, 'listRetiredWorktreeNames').mockResolvedValue({
    retiredNamesByRepo: {},
    retiredNameTiersByRepo: {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: new-worktree test reads only created worktree id, repoId, and displayName.
  vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue({
    worktree: { id: WORKER_WORKSPACE, repoId: 'repo', path: '/tmp/worktree', displayName: 'wt' }
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockImplementation(
    async (worktree, agent) => ({
      supported: args.supportFor ? args.supportFor(worktree, agent) : true
    })
  )
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      provider: agent,
      agent,
      runtimeKind: 'native',
      location: { ...base.location, workspaceId: WORKER_WORKSPACE, workspaceKind: 'git-worktree' },
      accountHome: botRecord.accountHome,
      options: runtime.structuredAgentSessionLaunchSeedOptions(agent)
    })
  )
  const host = {
    create: vi.fn(
      async (
        _caller: unknown,
        attach: {
          envelope: { sessionId: string }
          agent: Bot['agent']
          options?: Record<string, string>
        }
      ) => {
        const createdBase = agentSessionRecordFixture(
          agentSessionLeaseFixture({ sessionId: attach.envelope.sessionId })
        )
        records.set(attach.envelope.sessionId, {
          ...createdBase,
          provider: attach.agent,
          location: {
            ...base.location,
            workspaceId: WORKER_WORKSPACE,
            workspaceKind: 'git-worktree'
          },
          options: attach.options
        })
        return { ok: true, value: { sessionId: attach.envelope.sessionId, fence: 1 } }
      }
    ),
    send: vi.fn(async () => ({
      ok: true,
      value: { clientMessageId: 'msg-1', submission: { dispatchState: 'accepted' as const } }
    })),
    waitForSendSettlement: vi.fn(async () => undefined),
    close: vi.fn(async () => ({ ok: true as const, value: undefined })),
    conversation: vi.fn(async () => null),
    hasSession: () => false,
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    reads: {
      childLaunchPermissionMode: () => undefined,
      agentStarting: () => false,
      startWindingDown: () => false
    },
    deps: {
      logger: { warn: () => {} },
      adapter: {
        runningPermissionMode: () => undefined,
        permissionModeRequiresAcquisition: () => false
      },
      store: {
        getRecord: (id: string) => records.get(id) ?? null,
        requireWritableRecord: (id: string) => records.get(id) ?? null,
        selectWritableRecord: (id: string) =>
          records.has(id)
            ? { kind: 'writable' as const, record: records.get(id)! }
            : { kind: 'missing' as const },
        getConversation: (id: string) =>
          records.has(id) ? agentSessionConversationView(records.get(id)!) : null,
        listConversations: () => [...records.values()].map(agentSessionConversationView),
        lineageRevision: () => 0,
        getOperationRow: () => null
      },
      agents: { definition: (id: string) => structuredAgentRuntimeMetadata(id)?.definition ?? null }
    }
  }
  if (!args.withoutHost) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: in-memory structured host exercises startWorker -> create -> preamble settlement.
    setStructuredAgentSessionHost(host as never)
  }
  try {
    return await fn({
      db,
      runtime,
      caller,
      createdWorkers: () =>
        [...records.values()].filter((entry) => entry.location.workspaceId === WORKER_WORKSPACE)
    })
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    vi.restoreAllMocks()
  }
}
