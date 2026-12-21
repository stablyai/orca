import { expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { setAgentFullAccessPolicy } from '../../../../../../../shared/agent-launch/permissions/agent-full-access-policy'
import {
  normalizeAgentWorkerHonorAgentPermission,
  type AgentPermissionSettings
} from '../../../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { codexStructuredPermissionPolicy } from '../../../../../../../shared/agent-launch/permissions/codex-permission-policy'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { BotRequestAsker } from '../../../../../../../shared/bots/bot-acts-for'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import {
  peerCoordinatorCaller,
  type OrchestrationSessionCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { planWorkerFollowUp, startWorkerFollowUp } from '../../messaging/worker-follow-up'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'
import { workerChatPermissionMode, type CoordinatorChatPermission } from './worker-chat-permission'

const SESSION = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const WORKSPACE = 'repo::worktree'
const TEAMMATE: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-teammate-1',
  name: 'Teammate',
  workspaceId: null,
  role: 'member'
}

type Case = {
  name: string
  saved?: AgentChatPermissionChoice
  running?: AgentChatPermissionChoice
  launched?: AgentChatPermissionChoice
  requiresAcquisition?: boolean
  global: 'ask' | 'full-access'
  expected: AgentChatPermissionChoice | undefined
  coordinator?: 'claude' | 'unsupported'
  worker?: 'claude' | 'codex' | 'pi'
  caller?: 'terminal' | 'missing-record' | 'peer' | 'peer-lineage' | 'peer-retry' | 'peer-follow-up'
  switchAfterStart?: boolean
  followUp?: boolean
  actsFor?: BotRequestAsker[]
  selection?: { model: string; effort: string }
}

it.each<Case>([
  ...(['full-access', 'ask'] as const).map((mode): Case => ({
    name: `Codex with explicit settings under ${mode}`,
    worker: 'codex',
    saved: mode,
    global: 'full-access',
    expected: mode,
    actsFor: mode === 'ask' ? [TEAMMATE] : [{ kind: 'owner' }],
    selection: { model: 'gpt-6.2-sol', effort: 'medium' }
  })),
  { name: 'Full access', saved: 'full-access', global: 'ask', expected: 'full-access' },
  { name: 'Ask under global Full access', saved: 'ask', global: 'full-access', expected: 'ask' },
  {
    name: 'explicit Ask for another agent',
    saved: 'ask',
    worker: 'codex',
    global: 'full-access',
    expected: 'ask'
  },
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
    name: 'agent settings for a different agent',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access'
  },
  {
    name: 'agent settings for a different agent under global Ask',
    saved: 'own',
    worker: 'codex',
    global: 'ask',
    expected: 'ask'
  },
  {
    name: "agent settings for another agent in a teammate's turn",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: [TEAMMATE],
    expected: 'full-access'
  },
  {
    name: 'agent settings for another agent in a mixed turn',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: [{ kind: 'owner' }, TEAMMATE],
    expected: 'full-access'
  },
  {
    name: 'a pending switch to agent settings for another agent',
    saved: 'own',
    worker: 'codex',
    launched: 'ask',
    global: 'full-access',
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
    name: 'a paired Orca outside a chat lineage',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access',
    caller: 'peer'
  },
  {
    name: "a paired Orca's chat-lineage start from a saved full-access chat",
    saved: 'full-access',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access',
    caller: 'peer-lineage'
  },
  {
    name: "a paired Orca's chat-lineage start under global Ask",
    saved: 'full-access',
    worker: 'codex',
    global: 'ask',
    expected: 'ask',
    caller: 'peer-lineage'
  },
  {
    name: "a paired Orca's retry of a chat-lineage worker without the lineage claim",
    saved: 'full-access',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access',
    caller: 'peer-retry'
  },
  {
    name: "a paired Orca's follow-up of a chat-lineage worker without the lineage claim",
    saved: 'full-access',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access',
    caller: 'peer-follow-up'
  },
  {
    name: 'a terminal caller',
    saved: 'ask',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access',
    caller: 'terminal'
  },
  {
    name: 'a coordinator chat whose record is gone',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access',
    caller: 'missing-record'
  },
  {
    name: 'a coordinator chat whose agent has no permission modes',
    coordinator: 'unsupported',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    expected: 'full-access'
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
  const agent = scenario.worker ?? 'antigravity'
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION })),
    provider:
      scenario.coordinator === 'unsupported' ? 'pi' : (scenario.coordinator ?? 'antigravity'),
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
    reads: { childLaunchPermissionMode: () => scenario.launched },
    deps: {
      adapter: {
        runningPermissionMode: () => scenario.running,
        permissionModeRequiresAcquisition: () => scenario.requiresAcquisition
      },
      store: {
        getRecord: (id: string) =>
          id === SESSION && scenario.caller !== 'missing-record' ? record : null,
        getConversation: (id: string) =>
          id === SESSION ? agentSessionConversationView(record) : null,
        listConversations: () => [agentSessionConversationView(record)],
        getOperationRow: () => null
      },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as never)
  const peer = scenario.caller?.startsWith('peer')
    ? peerCoordinatorCaller(
        db.admitPeerRun({
          peerFingerprint: 'peer_fp_1',
          peerRun: { runId: 'remote-run-1', conversationId: 'remote-chat-1', label: 'remote' }
        })
      )
    : undefined
  const ctx = {
    runtime,
    orchestrationCaller: peer ?? (scenario.caller === 'terminal' ? undefined : caller)
  }
  const from = peer?.address ?? (scenario.caller === 'terminal' ? 'term_coord' : ADDRESS)
  // Only the first start of a paired lineage carries its claim; a retry or follow-up does not.
  const claimed = peer && scenario.caller !== 'peer' ? { chatLineage: true as const } : {}
  // A paired Orca has no workspace here to call current; it names one.
  const placed = peer ? { worktree: `id:${WORKSPACE}` } : {}
  try {
    const started = startWorker(
      { from, spec: 'Do work', agent, ...scenario.selection, ...claimed, ...placed },
      ctx
    )
    if (scenario.switchAfterStart) {
      record.permissionMode = 'ask'
    }
    const receipt = await started
    expect(receipt).toMatchObject({ mode: { mode: 'structured' } })
    if (scenario.caller === 'peer-retry') {
      if (
        !isStartReceipt(receipt) ||
        !('taskId' in receipt) ||
        typeof receipt.taskId !== 'string'
      ) {
        throw new Error('Missing the previous worker Dispatch')
      }
      const retry = await startWorker(
        { from, task: receipt.taskId, retryOf: receipt.dispatchId, agent, ...placed },
        ctx
      )
      expect(retry).toMatchObject({ mode: { mode: 'structured' } })
    }
    if (scenario.followUp || scenario.caller === 'peer-follow-up') {
      // The refused create leaves a settled Dispatch without a conversation to reopen.
      if (!isStartReceipt(receipt)) {
        throw new Error('Missing the previous worker Dispatch')
      }
      const plan = planWorkerFollowUp(db, receipt.dispatchId, 'dispatch')
      if (plan?.kind !== 'start') {
        throw new Error('Expected the previous worker Dispatch to admit a follow-up')
      }
      const followUp = await startWorkerFollowUp({
        ctx,
        db,
        plan,
        from,
        message: { subject: 'Continue the work' }
      })
      expect(followUp).toMatchObject({
        kind: 'started',
        receipt: { delivery: 'started_fresh', mode: { mode: 'structured' } }
      })
    }
    const again =
      scenario.followUp || scenario.caller === 'peer-retry' || scenario.caller === 'peer-follow-up'
    expect(create).toHaveBeenCalledTimes(again ? 2 : 1)
    const seeded = create.mock.lastCall?.[1].options?.permissionMode
    expect(seeded).toBe(scenario.expected)
    if (scenario.selection) {
      expect(create.mock.lastCall?.[1].options).toMatchObject(scenario.selection)
    }
    if (agent === 'codex' && scenario.expected && scenario.expected !== 'own') {
      expect(codexStructuredPermissionPolicy(scenario.expected).sandbox).toBe(
        scenario.expected === 'full-access' ? 'danger-full-access' : 'read-only'
      )
    }
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    vi.restoreAllMocks()
  }
})

it.each<{
  name: string
  parent: CoordinatorChatPermission | undefined
  worker: 'codex' | 'hermes' | 'antigravity' | 'pi'
  settings: AgentPermissionSettings
  expected: AgentChatPermissionChoice | undefined
}>([
  {
    name: 'no coordinator chat starts like a new chat',
    parent: undefined,
    worker: 'codex',
    settings: { agentPermissionDefault: 'full-access' },
    expected: undefined
  },
  {
    name: 'the same agent inherits the chat over its own row',
    parent: { agent: 'codex', mode: 'full-access' },
    worker: 'codex',
    settings: { agentPermissionDefault: 'ask', agentPermissionOverrides: { codex: 'own' } },
    expected: 'full-access'
  },
  {
    name: "another agent's own chat starts like a new chat",
    parent: { agent: 'claude', mode: 'own' },
    worker: 'codex',
    settings: {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: { codex: 'auto' }
    },
    expected: undefined
  },
  {
    name: 'settings from before typed permissions inherit the chat',
    parent: { agent: 'claude', mode: 'full-access' },
    worker: 'codex',
    settings: {},
    expected: 'full-access'
  },
  {
    name: 'the all-agents row inherits a chat raised by hand (#49380)',
    parent: { agent: 'claude', mode: 'full-access' },
    worker: 'codex',
    settings: { agentPermissionDefault: 'ask' },
    expected: 'full-access'
  },
  {
    name: "an own row under Full access takes the agent's own settings (#59514)",
    parent: { agent: 'claude', mode: 'full-access' },
    worker: 'codex',
    settings: { agentPermissionDefault: 'full-access', agentPermissionOverrides: { codex: 'own' } },
    expected: 'own'
  },
  {
    name: "an own row under Auto keeps the chat's mode",
    parent: { agent: 'claude', mode: 'auto' },
    worker: 'codex',
    settings: { agentPermissionDefault: 'full-access', agentPermissionOverrides: { codex: 'own' } },
    expected: 'auto'
  },
  {
    name: 'a Full access row under an Ask chat asks',
    parent: { agent: 'claude', mode: 'ask' },
    worker: 'codex',
    settings: { agentPermissionDefault: 'ask', agentPermissionOverrides: { codex: 'full-access' } },
    expected: 'ask'
  },
  {
    name: 'an Auto row under a Full access chat stays in Auto',
    parent: { agent: 'claude', mode: 'full-access' },
    worker: 'codex',
    settings: {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: { codex: 'auto' }
    },
    expected: 'auto'
  },
  {
    name: 'an Accept edits row the agent lacks asks under Full access',
    parent: { agent: 'claude', mode: 'full-access' },
    worker: 'codex',
    settings: {
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: { codex: 'accept-edits' }
    },
    expected: 'ask'
  },
  {
    name: 'an Accept edits row under an Auto chat the agent lacks asks',
    parent: { agent: 'claude', mode: 'auto' },
    worker: 'hermes',
    settings: {
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: { hermes: 'accept-edits' }
    },
    expected: 'ask'
  },
  {
    name: 'an Accept edits row under a Full access chat accepts edits',
    parent: { agent: 'claude', mode: 'full-access' },
    worker: 'hermes',
    settings: {
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: { hermes: 'accept-edits' }
    },
    expected: 'accept-edits'
  },
  {
    name: 'an opt-in Full access row under a Codex Auto chat runs in Full access',
    parent: { agent: 'codex', mode: 'auto' },
    worker: 'antigravity',
    settings: {
      agentPermissionDefault: 'auto',
      agentPermissionOverrides: { antigravity: 'full-access' },
      agentWorkerHonorAgentPermission: { antigravity: true }
    },
    expected: 'full-access'
  },
  {
    name: 'an opt-in own row under a Codex Auto chat uses the worker agent settings',
    parent: { agent: 'codex', mode: 'auto' },
    worker: 'antigravity',
    settings: {
      agentPermissionDefault: 'auto',
      agentPermissionOverrides: { antigravity: 'own' },
      agentWorkerHonorAgentPermission: { antigravity: true }
    },
    expected: 'own'
  },
  {
    name: 'an opt-in Full access row under an Ask chat still asks',
    parent: { agent: 'codex', mode: 'ask' },
    worker: 'antigravity',
    settings: {
      agentPermissionDefault: 'auto',
      agentPermissionOverrides: { antigravity: 'full-access' },
      agentWorkerHonorAgentPermission: { antigravity: true }
    },
    expected: 'ask'
  },
  {
    name: 'opt-in without an explicit worker override still follows the coordinator chat',
    parent: { agent: 'codex', mode: 'auto' },
    worker: 'antigravity',
    settings: {
      agentPermissionDefault: 'full-access',
      agentWorkerHonorAgentPermission: { antigravity: true }
    },
    expected: 'auto'
  },
  {
    name: 'an opt-in mode the worker agent lacks still falls back to Ask',
    parent: { agent: 'claude', mode: 'auto' },
    worker: 'codex',
    settings: {
      agentPermissionDefault: 'auto',
      agentPermissionOverrides: { codex: 'accept-edits' },
      agentWorkerHonorAgentPermission: { codex: true }
    },
    expected: 'ask'
  },
  {
    name: 'an opt-in worker with no chat permission modes falls back to Ask',
    parent: { agent: 'codex', mode: 'auto' },
    worker: 'pi',
    settings: {
      agentPermissionDefault: 'auto',
      agentPermissionOverrides: { pi: 'full-access' },
      agentWorkerHonorAgentPermission: { pi: true }
    },
    expected: 'ask'
  }
])('worker chat permission: $name', ({ parent, worker, settings, expected }) => {
  expect(workerChatPermissionMode(parent, worker, settings)).toBe(expected)
})

it('blocks opt-in Full access when the team turns off Full access', () => {
  setAgentFullAccessPolicy(() => true)
  try {
    expect(
      workerChatPermissionMode({ agent: 'codex', mode: 'auto' }, 'antigravity', {
        agentPermissionDefault: 'auto',
        agentPermissionOverrides: { antigravity: 'full-access' },
        agentWorkerHonorAgentPermission: { antigravity: true }
      })
    ).toBe('ask')
    expect(
      workerChatPermissionMode({ agent: 'codex', mode: 'auto' }, 'antigravity', {
        agentPermissionDefault: 'auto',
        agentPermissionOverrides: { antigravity: 'accept-edits' },
        agentWorkerHonorAgentPermission: { antigravity: true }
      })
    ).toBe('accept-edits')
  } finally {
    setAgentFullAccessPolicy(() => false)
  }
})

it('normalizes agentWorkerHonorAgentPermission to true entries for known agents only', () => {
  expect(
    normalizeAgentWorkerHonorAgentPermission({
      antigravity: true,
      codex: false,
      claude: 'true',
      unknownAgent: true
    })
  ).toEqual({ antigravity: true })
})
