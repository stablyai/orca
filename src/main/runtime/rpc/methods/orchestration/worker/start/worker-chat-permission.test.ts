import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import type { BotRequestAsker } from '../../../../../../../shared/bots/bot-acts-for'
import { codexStructuredPermissionPolicy } from '../../../../../../../shared/agent-launch/permissions/codex-permission-policy'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { codexProviderHandle } from '../../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import Database from '../../../../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../../../../../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../../../../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../../../../../../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../../../../../../native-chat/agent-session-journal/journal-domain-item'
import { readJournalDomainTurnAttribution } from '../../../../../../native-chat/agent-session-journal/journal-domain-turn-attribution'
import { readJournalDomainAcceptedSendOfRow } from '../../../../../../native-chat/agent-session-journal/journal-domain-send-and-prompt-reads'
import { JournalSqlScope } from '../../../../../../native-chat/agent-session-journal/journal-sql-scope'
import type { ResolveDispatchInput } from '../../../../../../native-chat/agent-session-journal/journal-store-contracts'
import { agentSessionFailureWords } from '../../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { codexTurnLifecycleIdentity } from '../../../../../../codex/structured/journal/codex-structured-journal-translation-turns'

const SESSION = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const WORKSPACE = 'repo::worktree'

/** A message the coordinator chat took: the owner typing at the host's window, a Slack person
 *  asking through the conversation, or a worker's report. */
type Message = 'owner-typed' | 'owner-asked' | 'teammate-asked' | 'report'

/** The coordinator's running turn in its real journal: the messages the provider accepted into
 *  it, a send still queued or refused, and an input the turn takes while the start reads it. */
type Input = {
  accepted: Message[]
  queued?: Message
  refusedSteer?: Message
  steersDuringRead?: Message
  turnChangesDuringRead?: true
  idle?: true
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
  /** A paired Orca's start: fresh, claiming a chat lineage, or a retry or follow-up of a lineage
   *  worker that does not repeat the claim. */
  caller?: 'terminal' | 'missing-record' | 'peer' | 'peer-lineage' | 'peer-retry' | 'peer-follow-up'
  switchAfterStart?: boolean
  followUp?: boolean
  /** The coordinator conversation's acts-for record. */
  actsFor?: BotRequestAsker[]
  input?: Input
}

const OWNER_RECORD: BotRequestAsker[] = [{ kind: 'owner' }]
const OWNER_TYPED: Input = { accepted: ['owner-typed'] }
const OWNER_ASKED: Input = { accepted: ['owner-asked'] }

const text = (id: string) => [{ type: 'text' as const, text: id }]
const slackAsker = (role: 'owner' | 'member') => ({
  source: 'slack' as const,
  userId: role === 'owner' ? 'U1' : 'U2',
  name: role,
  role,
  place: { kind: 'public_channel' as const, id: 'C1' }
})
function messageBody(id: string, message: Message): AgentJournalMessageItem {
  switch (message) {
    case 'owner-typed':
      return { kind: 'message', role: 'user', blocks: text(id), typedBy: { by: 'host' } }
    case 'owner-asked':
    case 'teammate-asked':
      return {
        kind: 'message',
        role: 'user',
        blocks: text(id),
        origin: 'connector',
        asker: slackAsker(message === 'owner-asked' ? 'owner' : 'member')
      }
    case 'report':
      return {
        kind: 'message',
        role: 'user',
        blocks: text(id),
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'mail-notice',
            mailbox: 'chat',
            dispatchId: null,
            messages: [{ messageId: `report-${id}`, runId: 'run', from: 'worker' }]
          }
        }
      }
  }
}

/** A real journal for the coordinator chat, read through the same SQL the host's reads run. */
function coordinatorJournal(directory: string) {
  const journal = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(journal)
  ensureAgentSessionAttachmentClaimTables(journal)
  journal
    .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`)
    .run()
  const target = { sessionId: 'chat', epoch: 'epoch' }
  const facts = {
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    }
  }
  let now = 1_800_000_000_000
  let ordinal = 0
  let sends = 0
  const transaction = <T>(run: () => T): T => {
    journal.exec('BEGIN IMMEDIATE')
    try {
      const value = run()
      journal.exec('COMMIT')
      return value
    } catch (error) {
      journal.exec('ROLLBACK')
      throw error
    }
  }
  const scope = () => new JournalSqlScope(journal, 'chat', 'epoch')
  const turnIdentity = (turnId: string) => codexTurnLifecycleIdentity('chat', turnId)
  const dispatch = (input: ResolveDispatchInput) =>
    transaction(() =>
      applyJournalDomainDispatch(journal, target, { kind: 'dispatch', input }, now++)
    )
  /** Admit a send; `into` steers it at a running turn, and `verdict` is the provider's answer. */
  const send = (
    message: Message,
    into: string | null,
    verdict: 'started' | 'steered' | 'refused' | 'queued'
  ): string => {
    const id = `m${++sends}`
    const body = messageBody(id, message)
    transaction(() =>
      applyJournalDomainSubmission(
        journal,
        directory,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId: id,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
            fence: 1,
            origin: 'client',
            source: { kind: message === 'report' ? 'agent' : 'user' },
            handoverRecorded: true
          }
        },
        facts,
        now++
      )
    )
    if (verdict === 'queued') {
      return id
    }
    const turn = into ? turnIdentity(into) : null
    dispatch({
      clientMessageId: id,
      fence: 1,
      state: 'pending',
      turnScope: turn ? { kind: 'turn', turnItemId: agentJournalItemKey(turn) } : { kind: 'thread' }
    })
    if (verdict === 'refused') {
      dispatch({
        clientMessageId: id,
        fence: 1,
        state: 'rejected',
        ...agentSessionFailureWords({ kind: 'notSignedIn' }, { surface: 'rejection' })
      })
      return id
    }
    dispatch({
      clientMessageId: id,
      fence: 1,
      state: 'accepted',
      providerIdentity: {
        provider: 'codex',
        threadId: 'thread',
        turnId: 'echo',
        ordinal: ordinal++
      },
      ...(turn ? { answeredInTurn: { turn, via: verdict === 'steered' ? 'steer' : 'start' } } : {})
    })
    return id
  }
  const openTurn = (turnId: string, openerId: string) =>
    transaction(() =>
      applyJournalDomainItem(
        journal,
        target,
        {
          kind: 'item',
          identity: turnIdentity(turnId),
          body: {
            kind: 'turn',
            turnId,
            state: 'running',
            userItemId: agentJournalSubmissionKey(openerId)
          },
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        now++
      )
    )
  const head = () =>
    Number(
      journal.prepare(`SELECT last_sequence FROM journal_chat_state WHERE session_id='chat'`).get()
        ?.last_sequence
    )
  const reads = {
    turnAttribution: vi.fn(async (turnId: string, through: number) =>
      readJournalDomainTurnAttribution(scope(), turnId, through)
    ),
    acceptedSendOfRow: async (itemId: string | null) =>
      readJournalDomainAcceptedSendOfRow(scope(), itemId)
  }
  /** Run the coordinator turn `input` describes; its reads answer as the host's current work. */
  const run = (input: Input | undefined) => {
    let active: string | null = null
    if (input && !input.idle) {
      const [opener = 'owner-typed', ...steers] = input.accepted
      const first = send(opener, 'turn-1', 'started')
      openTurn('turn-1', first)
      active = 'turn-1'
      for (const steer of steers) {
        send(steer, 'turn-1', 'steered')
      }
      if (input.queued) {
        send(input.queued, null, 'queued')
      }
      if (input.refusedSteer) {
        send(input.refusedSteer, 'turn-1', 'refused')
      }
    }
    let workReads = 0
    const currentWorkAtRest = async () => {
      if (++workReads === 2 && input?.steersDuringRead) {
        send(input.steersDuringRead, 'turn-1', 'steered')
      }
      if (workReads === 2 && input?.turnChangesDuringRead) {
        openTurn('turn-2', send('owner-typed', 'turn-2', 'started'))
        active = 'turn-2'
      }
      const turnId = active
      return {
        cursor: { epoch: 'epoch', sequence: head() },
        activeTurn: () =>
          turnId ? { turnId, item: { itemId: agentJournalItemKey(turnIdentity(turnId)) } } : null
      }
    }
    return currentWorkAtRest
  }
  return { reads, run, close: () => journal.close() }
}

it.each<Case>([
  { name: 'Full access', saved: 'full-access', global: 'ask', expected: 'full-access' },
  { name: 'Ask under global Full access', saved: 'ask', global: 'full-access', expected: 'ask' },
  {
    name: 'explicit Ask for another agent in the owner turn',
    saved: 'ask',
    worker: 'codex',
    global: 'full-access',
    input: OWNER_TYPED,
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
    name: 'agent settings for another agent in a turn the owner typed',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    input: OWNER_TYPED,
    expected: 'full-access'
  },
  {
    name: 'agent settings for another agent in a turn the owner typed under global Ask',
    saved: 'own',
    worker: 'codex',
    global: 'ask',
    input: OWNER_TYPED,
    expected: 'ask'
  },
  {
    name: "agent settings for another agent in the owner's turn of an owner conversation",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    input: OWNER_ASKED,
    expected: 'full-access'
  },
  {
    name: 'agent settings for another agent in an owner turn with no acts-for record',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    input: OWNER_ASKED,
    expected: 'ask'
  },
  {
    name: "agent settings for another agent in a teammate's turn of an owner conversation",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    input: { accepted: ['teammate-asked'] },
    expected: 'ask'
  },
  {
    name: 'agent settings for another agent in an owner turn a teammate steered',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    input: { accepted: ['owner-asked', 'teammate-asked'] },
    expected: 'ask'
  },
  {
    name: "agent settings for another agent with a teammate's send still queued",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    input: { accepted: ['owner-typed'], queued: 'teammate-asked' },
    expected: 'full-access'
  },
  {
    name: "agent settings for another agent with a teammate's steer refused",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    input: { accepted: ['owner-typed'], refusedSteer: 'teammate-asked' },
    expected: 'full-access'
  },
  {
    name: 'agent settings for another agent when a teammate steers in during the read',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    input: { accepted: ['owner-typed'], steersDuringRead: 'teammate-asked' },
    expected: 'ask'
  },
  {
    name: 'agent settings for another agent when another turn starts during the read',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    input: { accepted: ['owner-typed'], turnChangesDuringRead: true },
    expected: 'ask'
  },
  {
    name: "agent settings for another agent in a turn only a worker's report woke",
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    input: { accepted: ['report'] },
    expected: 'ask'
  },
  {
    name: 'agent settings for another agent with no running turn',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    input: { accepted: [], idle: true },
    expected: 'ask'
  },
  {
    name: 'agent settings for another agent with no readable journal',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    actsFor: OWNER_RECORD,
    expected: 'ask'
  },
  {
    name: 'a pending switch to agent settings for another agent in the owner turn',
    saved: 'own',
    worker: 'codex',
    launched: 'ask',
    global: 'full-access',
    input: OWNER_TYPED,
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
    name: 'Claude settings for a Codex worker in the owner turn when Claude reports Accept Edits',
    coordinator: 'claude',
    worker: 'codex',
    saved: 'own',
    running: 'accept-edits',
    global: 'full-access',
    input: OWNER_TYPED,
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
    name: "a paired Orca's chat-lineage start",
    worker: 'codex',
    global: 'full-access',
    expected: 'ask',
    caller: 'peer-lineage'
  },
  {
    name: "a paired Orca's retry of a chat-lineage worker without the lineage claim",
    worker: 'codex',
    global: 'full-access',
    expected: 'ask',
    caller: 'peer-retry'
  },
  {
    name: "a paired Orca's follow-up of a chat-lineage worker without the lineage claim",
    worker: 'codex',
    global: 'full-access',
    expected: 'ask',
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
    input: OWNER_TYPED,
    expected: 'ask',
    caller: 'missing-record'
  },
  {
    name: 'a coordinator chat whose agent has no permission modes',
    coordinator: 'unsupported',
    saved: 'own',
    worker: 'codex',
    global: 'full-access',
    input: OWNER_TYPED,
    expected: 'ask'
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
  const directory = mkdtempSync(join(tmpdir(), 'orca-worker-chat-permission-'))
  const journal = coordinatorJournal(directory)
  if (scenario.actsFor) {
    db.recordBotConversationActsFor(SESSION, { actsFor: scenario.actsFor })
  }
  const currentWorkAtRest = journal.run(scenario.input)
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
    journalReads: async () => {
      if (!scenario.input) {
        throw new Error('unreadable journal')
      }
      return journal.reads
    },
    reads: {
      childLaunchPermissionMode: () => scenario.launched,
      currentWorkAtRest
    },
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
      agents: { definition: () => ({}) }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as never)
  const peer = scenario.caller?.startsWith('peer')
    ? peerCoordinatorCaller(
        db.admitPeerRun({
          peerFingerprint: 'home_fp',
          peerRun: { runId: 'home-run', conversationId: 'home-conversation', label: 'home' }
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
    const started = startWorker({ from, spec: 'Do work', agent, ...claimed, ...placed }, ctx)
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
    if (agent === 'codex' && scenario.expected && scenario.expected !== 'own') {
      // The policy the Codex thread opens with: Full access only for the owner's exact turn.
      expect(codexStructuredPermissionPolicy(scenario.expected).sandbox).toBe(
        scenario.expected === 'full-access' ? 'danger-full-access' : 'read-only'
      )
    }
    if (
      scenario.input &&
      !scenario.input.idle &&
      !scenario.caller &&
      record.provider === 'antigravity' &&
      agent === 'codex' &&
      scenario.saved === 'own' &&
      !scenario.launched
    ) {
      // Read only the running turn's own accepted input, never the chat's history.
      expect(journal.reads.turnAttribution).toHaveBeenCalledWith('turn-1', expect.any(Number))
    }
  } finally {
    setStructuredAgentSessionHost(null)
    journal.close()
    rmSync(directory, { recursive: true, force: true })
    db.close()
    vi.restoreAllMocks()
  }
})

it('takes no permission override on worker-start', () => {
  const parsed = WorkerStartParams.safeParse({
    spec: 'Do work',
    agent: 'codex',
    retryOf: 'ctx_1',
    task: 'task_1',
    permission: 'full-access'
  })
  expect(parsed.success && 'permission' in parsed.data).toBe(false)
})
