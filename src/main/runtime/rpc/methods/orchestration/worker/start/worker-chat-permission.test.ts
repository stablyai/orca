import { expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { planWorkerFollowUp, startWorkerFollowUp } from '../../messaging/worker-follow-up'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'
import type { BotRequestAsker } from '../../../../../../../shared/bots/bot-acts-for'
import type { BotActingTurn } from '../../../../../../bots/bot-request-asker'
import type * as BotRecipient from '../../messaging/bot-recipient'

// The coordinator's running turn, as Orca's turn reader reports it; null fails the read.
const runningTurn = vi.hoisted(() => {
  const state: { current: Partial<BotActingTurn> | null } = { current: null }
  return state
})
vi.mock('../../messaging/bot-recipient', async (importOriginal) => ({
  ...(await importOriginal<typeof BotRecipient>()),
  readBotTurn: async () => {
    if (!runningTurn.current) {
      throw new Error('unreadable turn')
    }
    const turn: BotActingTurn = {
      rootItemId: 'message-1',
      askers: [],
      askedBy: [],
      request: null,
      actingOnRequestId: null,
      requestIds: [],
      wokenAt: null,
      ...runningTurn.current
    }
    return { turn, conversation: null, actsFor: [], triggeredBy: null }
  }
}))

const SESSION = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const WORKSPACE = 'repo::worktree'

type Case = {
  name: string
  saved?: AgentChatPermissionChoice
  running?: AgentChatPermissionChoice
  launched?: AgentChatPermissionChoice
  requiresAcquisition?: boolean
  global: 'ask' | 'full-access'
  expected: AgentChatPermissionChoice | undefined
  coordinator?: 'claude'
  worker?: 'claude' | 'codex' | 'pi'
  terminalCaller?: boolean
  switchAfterStart?: boolean
  followUp?: boolean
  retryPermission?: 'allowed' | 'denied'
  idle?: boolean
  /** The coordinator conversation's acts-for record. */
  actsFor?: BotRequestAsker[]
  /** The coordinator's running turn. */
  turn?: Partial<BotActingTurn>
}

const person = (role: 'owner' | 'member'): BotRequestAsker => ({
  kind: 'person',
  source: 'slack',
  userId: role === 'owner' ? 'U1' : 'U2',
  workspaceId: 'T1',
  role
})
const OWNER_RECORD: BotRequestAsker[] = [{ kind: 'owner' }]
const OWNER_TURN: Partial<BotActingTurn> = { askers: [person('owner')] }

it.each<Case>([
  { name: 'Full access', saved: 'full-access', global: 'ask', expected: 'full-access' },
  { name: 'Ask under global Full access', saved: 'ask', global: 'full-access', expected: 'ask' },
  {
    name: 'an Ask follow-up that starts fresh under global Full access',
    saved: 'ask',
    global: 'full-access',
    expected: 'ask',
    followUp: true
  },
  {
    name: 'Accept Edits for a worker that lacks it',
    saved: 'accept-edits',
    worker: 'codex',
    global: 'full-access',
    expected: 'ask'
  },
  {
    name: 'agent settings for the same agent',
    saved: 'own',
    global: 'full-access',
    expected: 'own'
  },
  {
    name: "agent settings for a different agent in the owner's running turn",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    turn: OWNER_TURN,
    expected: 'full-access'
  },
  {
    name: "agent settings for a different agent in the owner's running turn under global Ask",
    saved: 'own',
    worker: 'codex',
    global: 'ask',
    actsFor: OWNER_RECORD,
    turn: OWNER_TURN,
    expected: 'ask'
  },
  {
    name: "agent settings for a different agent in a teammate's turn of an owner conversation",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    turn: { askers: [person('owner'), person('member')] },
    expected: 'ask'
  },
  {
    name: 'agent settings for a different agent in a turn for an unknown asker',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    turn: { askers: [{ kind: 'unknown' }] },
    expected: 'ask'
  },
  {
    name: 'agent settings for a different agent in a conversation with no acts-for record',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    turn: OWNER_TURN,
    expected: 'ask'
  },
  {
    name: 'agent settings for a different agent in a turn typed by the owner',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    turn: { typedByOwner: true },
    expected: 'full-access'
  },
  {
    name: 'agent settings with a historical owner turn and no active turn',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    turn: OWNER_TURN,
    idle: true,
    expected: 'ask'
  },
  {
    name: 'an owner-authorized Codex retry with explicit Full access',
    saved: 'ask',
    worker: 'codex',
    global: 'ask',
    actsFor: OWNER_RECORD,
    turn: OWNER_TURN,
    retryPermission: 'allowed',
    expected: 'full-access'
  },
  {
    name: 'a teammate requesting Full access for a Codex retry',
    saved: 'ask',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    turn: { askers: [person('owner'), person('member')] },
    retryPermission: 'denied',
    expected: 'ask'
  },
  {
    name: 'agent settings for a different agent with no running turn',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    turn: { rootItemId: null, askers: OWNER_RECORD },
    expected: 'ask'
  },
  {
    name: 'agent settings for a different agent when the running turn cannot be read',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    expected: 'ask'
  },
  {
    name: 'Claude settings for a Claude worker when Claude reports Accept Edits',
    coordinator: 'claude',
    worker: 'claude',
    saved: 'own',
    running: 'accept-edits',
    global: 'full-access',
    expected: 'own'
  },
  {
    name: 'Claude settings for a Codex worker when Claude reports Accept Edits',
    coordinator: 'claude',
    worker: 'codex',
    saved: 'own',
    running: 'accept-edits',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    turn: OWNER_TURN,
    expected: 'full-access'
  },
  {
    name: 'Claude settings launched as own when Claude reports Accept Edits',
    coordinator: 'claude',
    worker: 'claude',
    saved: 'own',
    running: 'accept-edits',
    launched: 'own',
    global: 'full-access',
    expected: 'own'
  },
  {
    name: 'a switch from Ask to agent settings that requires acquisition',
    coordinator: 'claude',
    worker: 'claude',
    saved: 'own',
    running: 'ask',
    launched: 'own',
    requiresAcquisition: true,
    global: 'full-access',
    expected: 'ask'
  },
  {
    name: 'a switch to agent settings after launching with Ask without an acquisition report',
    saved: 'own',
    launched: 'ask',
    global: 'full-access',
    expected: 'ask'
  },
  {
    name: 'Full access that still requires acquisition despite the running mode report',
    saved: 'full-access',
    running: 'full-access',
    launched: 'full-access',
    requiresAcquisition: true,
    global: 'full-access',
    expected: 'ask'
  },
  {
    name: 'a pending switch to Full access',
    saved: 'full-access',
    running: 'ask',
    global: 'full-access',
    expected: 'ask'
  },
  {
    name: 'a pending switch to Ask',
    saved: 'ask',
    running: 'full-access',
    global: 'full-access',
    expected: 'ask'
  },
  {
    name: 'a pending switch to Full access without an adapter report',
    coordinator: 'claude',
    saved: 'full-access',
    launched: 'ask',
    global: 'full-access',
    expected: 'ask'
  },
  {
    name: 'a mode picked after the start',
    saved: 'full-access',
    running: 'full-access',
    global: 'ask',
    expected: 'full-access',
    switchAfterStart: true
  },
  {
    name: 'a terminal caller',
    saved: 'ask',
    global: 'full-access',
    expected: 'full-access',
    terminalCaller: true
  },
  { name: 'a chat with no saved mode', global: 'full-access', expected: 'ask' },
  {
    name: 'a worker with no permission modes',
    saved: 'ask',
    worker: 'pi',
    global: 'full-access',
    expected: undefined
  }
])('seeds the new worker chat for $name', async (scenario) => {
  const { db, runtime } = createWorkerReleaseFixture()
  if (scenario.actsFor) {
    db.recordBotConversationActsFor(SESSION, { actsFor: scenario.actsFor })
  }
  runningTurn.current = scenario.turn ?? null
  const agent = scenario.worker ?? 'antigravity'
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION })),
    provider: scenario.coordinator ?? 'antigravity',
    permissionMode: scenario.saved
  }
  const caller: OrchestrationSessionCaller = {
    address: ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: SESSION,
    sessionId: SESSION,
    workspaceId: WORKSPACE
  }
  const create = vi.fn<StructuredAgentSessionHost['create']>().mockResolvedValue({
    ok: false,
    refusal: refuse(
      'agent_session_operation_invalid',
      { reason: 'requestMalformed' },
      'Test stops at chat creation.'
    )
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker and chat seeding.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({
      nativeChatPermissionMode: scenario.global,
      nativeChatProviders: { [agent]: true }
    })
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({ supported: true })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent: provider }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      provider,
      agent: provider,
      runtimeKind: 'native',
      location: { ...record.location, workspaceId: WORKSPACE },
      accountHome: record.accountHome,
      options: runtime.structuredAgentSessionLaunchSeedOptions(provider)
    })
  )
  const host = {
    create,
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    reads: {
      childLaunchPermissionMode: () => scenario.launched,
      currentWorkAtRest: async () => ({ activeTurnId: () => (scenario.idle ? null : 'running') })
    },
    deps: {
      adapter: {
        runningPermissionMode: () => scenario.running,
        permissionModeRequiresAcquisition: () => scenario.requiresAcquisition
      },
      store: {
        getRecord: (id: string) => (id === SESSION ? record : null),
        getConversation: (id: string) =>
          id === SESSION ? agentSessionConversationView(record) : null,
        listConversations: () => [agentSessionConversationView(record)],
        getOperationRow: () => null
      },
      agents: { definition: () => ({}) }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as never)
  try {
    const started = startWorker(
      { from: scenario.terminalCaller ? 'term_coord' : ADDRESS, spec: 'Do work', agent },
      { runtime, orchestrationCaller: scenario.terminalCaller ? undefined : caller }
    )
    if (scenario.switchAfterStart) {
      record.permissionMode = 'ask'
    }
    const receipt = await started
    expect(receipt).toMatchObject({ mode: { mode: 'structured' } })
    if (scenario.retryPermission) {
      if (
        !isStartReceipt(receipt) ||
        !('taskId' in receipt) ||
        typeof receipt.taskId !== 'string'
      ) {
        throw new Error('Missing the previous worker Dispatch')
      }
      const retry = startWorker(
        {
          from: ADDRESS,
          task: receipt.taskId,
          retryOf: receipt.dispatchId,
          agent,
          permission: 'full-access'
        },
        { runtime, orchestrationCaller: caller }
      )
      await (scenario.retryPermission === 'denied'
        ? expect(retry).rejects.toMatchObject({ code: 'permission_denied' })
        : expect(retry).resolves.toMatchObject({ mode: { mode: 'structured' } }))
    }
    if (scenario.followUp) {
      // The refused create leaves a settled Dispatch without a conversation to reopen.
      if (!isStartReceipt(receipt)) {
        throw new Error('Missing the previous worker Dispatch')
      }
      const plan = planWorkerFollowUp(db, receipt.dispatchId, 'dispatch')
      if (plan?.kind !== 'start') {
        throw new Error('Expected the previous worker Dispatch to admit a follow-up')
      }
      const followUp = await startWorkerFollowUp({
        ctx: { runtime, orchestrationCaller: caller },
        db,
        plan,
        from: ADDRESS,
        message: { subject: 'Continue the work' }
      })
      expect(followUp).toMatchObject({
        kind: 'started',
        receipt: { delivery: 'started_fresh', mode: { mode: 'structured' } }
      })
    }
    expect(create).toHaveBeenCalledTimes(
      scenario.followUp || scenario.retryPermission === 'allowed' ? 2 : 1
    )
    expect(create.mock.lastCall?.[1].options?.permissionMode).toBe(scenario.expected)
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    vi.restoreAllMocks()
  }
})
