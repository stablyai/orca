import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  dispatchRejectedByTransientStartFailure,
  wireRefusalIsTransientStartFailure
} from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { runJournalTransaction } from '../../../../native-chat/agent-session-journal/database/journal-database'
import { applyJournalDomainDispatch } from '../../../../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainGenerationSettlement } from '../../../../native-chat/agent-session-journal/item-lifecycle/journal-domain-generation-settlement'
import { readJournalDomainHistoryPage } from '../../../../native-chat/agent-session-journal/history/journal-domain-history-page'
import { readJournalDomainMailObservation } from '../../../../native-chat/agent-session-journal/submissions/journal-domain-mail-observation'
import { migrateJournalDomainSchema } from '../../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { JournalSqlScope } from '../../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../../../../native-chat/agent-session-journal/status/journal-sql-status-context'
import { readJournalSqlStatusState } from '../../../../native-chat/agent-session-journal/status/journal-sql-status-state'
import { withHostTurnEnd } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-turn-end-policy'
import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import { AgentSessionAcquisitionExitProvenError } from '../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { failedAcquisitionRefusal } from '../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-failed-create-refusal'
import { AgentSessionAcquisitionRefusal } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { structuredAgentSessionStartRefused } from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-agent-start'
import {
  startupAcquisitionRefusal,
  structuredAgentSessionStartFailure,
  type StructuredAgentSessionStartFailureCause
} from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { AgentSessionStartFailure } from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { codexStartFailure } from '../../../../codex/app-server/codex-startup-outcome'
import { CodexAppServerRequestError } from '../../../../codex/app-server/codex-app-server-request-error'
import { CodexAppServerExitError } from '../../../../codex/app-server/codex-app-server-exit-error'
import {
  mintAgentSessionOperationId,
  structuredMailCardIdOf,
  structuredMailCardMemberId
} from './structured-pointer-operation-id'
import {
  recordStructuredAgentSessionStartFailure,
  refusedStructuredAgentSessionStart
} from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure-row'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS } from '../structured-mail/structured-mail-start-retry'
import { offerMailToAnyAgent, offerRestoredMailOnlyToRunningAgent } from './restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import type { StructuredPointerSendOutcome } from './structured-mailbox-pointer-host-contract'

const SESSION_A = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a11')
const SESSION_B = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a12')
const openDbs = new Set<OrchestrationDb>()
const restoredHandles = new Set<string>()
const cleanups: (() => void)[] = []

afterEach(() => {
  vi.useRealTimers()
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
  for (const h of restoredHandles) {
    offerMailToAnyAgent(h)
  }
  restoredHandles.clear()
  for (const db of openDbs) {
    db.close()
  }
  openDbs.clear()
})

const obs = (
  state: JournalMailObservation['state'],
  body: AgentJournalMessageItem | null = null
): JournalMailObservation => ({ epoch: '', state, body, withdrawal: 'unknown' })
const retryableRejection = () =>
  obs({ kind: 'rejected', cancelled: false, recovered: false, retryable: true })

function enqueue(db: OrchestrationDb, sessionId: typeof SESSION_A, body: string) {
  const run = db.runs.createRun({
    objective: 'retry-test',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: sessionId
  })
  const mailbox = `run:${run.id}`
  const message = db.messages.insertMessage({
    runId: run.id,
    from: 'worker-1',
    to: mailbox,
    subject: 'Update',
    body
  })
  return { mailbox, message }
}

function createHarness(db: OrchestrationDb, startRetryDelaysMs: readonly number[]) {
  const sends: { sessionId: string; operationId: string; body: AgentJournalMessageItem }[] = []
  const observations = new Map<string, JournalMailObservation>()
  let fence: number | null = 1
  let plan: (op: string) => StructuredPointerSendOutcome = () => ({
    kind: 'sent',
    state: 'unknown'
  })
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) => {
      const run = handle.startsWith('run:') ? db.runs.getRun(handle.slice(4)) : null
      const owner = run ? currentRunCoordinatorOrcaSessionId(run) : null
      return owner ? { sessionId: owner, dispatchId: null } : null
    },
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    startRetryDelaysMs,
    host: {
      send: async (input) => {
        sends.push({ sessionId: input.sessionId, operationId: input.operationId, body: input.body })
        const outcome = plan(input.operationId)
        if (outcome.kind === 'sent' || outcome.kind === 'queued') {
          input.admitted?.()
        }
        return outcome
      },
      observe: async (s, op) => observations.get(`${s}:${op}`)?.state ?? { kind: 'unknown' },
      observeMail: async (a) =>
        observations.get(`${a.session_id}:${a.operation_id}`) ?? obs({ kind: 'unknown' }),
      wakeQueue: () => {},
      withdraw: async (s, op) => observations.get(`${s}:${op}`)?.state ?? { kind: 'unknown' },
      currentFence: () => fence,
      watchJournal: () => () => {}
    }
  })
  const drain = async (mailbox: string) => {
    delivery.deliverForHandle(mailbox)
    await delivery.afterPass(mailbox, async () => undefined)
    await Promise.resolve()
    await delivery.afterPass(mailbox, async () => undefined)
  }
  return {
    sends,
    delivery,
    drain,
    setFence: (next: number | null) => {
      fence = next
    },
    setPlan: (next: typeof plan) => {
      plan = next
    },
    setObs: (s: string, op: string, o: JournalMailObservation) => observations.set(`${s}:${op}`, o)
  }
}

describe('structured mail start-failure retries', () => {
  it('recovers after alternating refusals and rejections without waking restored mail', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.add(db)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const flaky = enqueue(db, SESSION_A, 'alternating transient failure')
    const h = createHarness(db, [50, 100])
    let n = 0
    h.setPlan((op) => {
      n += 1
      if (n % 2 === 1) {
        h.setObs(SESSION_A, op, retryableRejection())
        return { kind: 'sent', state: 'rejected' }
      }
      return { kind: 'refused' }
    })
    await h.drain(flaky.mailbox)
    await vi.advanceTimersByTimeAsync(10_000)
    await h.drain(flaky.mailbox)
    expect(h.sends).toHaveLength(3)
    // The first slow probe is refused before admission. No new mail arrives to trigger another.
    await vi.advanceTimersToNextTimerAsync()
    await h.delivery.afterPass(flaky.mailbox, async () => undefined)
    expect(h.sends).toHaveLength(4)
    h.setPlan((op) => {
      h.setObs(SESSION_A, op, obs({ kind: 'accepted' }, h.sends.at(-1)!.body))
      return { kind: 'sent', state: 'accepted' }
    })
    await vi.advanceTimersToNextTimerAsync()
    await h.delivery.afterPass(flaky.mailbox, async () => undefined)
    expect(h.sends).toHaveLength(5)
    expect(db.inbox.getMessageById(flaky.message.id)!.read).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    const restored = enqueue(db, SESSION_B, 'restored after restart')
    offerRestoredMailOnlyToRunningAgent(restored.mailbox)
    restoredHandles.add(restored.mailbox)
    db.structuredMailSends.reserveStructuredMailSend({
      mailbox_handle: restored.mailbox,
      message_id: restored.message.id,
      session_id: SESSION_B,
      operation_id: 'op-restored',
      minted_at_ms: Date.now()
    })
    h.setObs(SESSION_B, 'op-restored', retryableRejection())
    await h.delivery.withdrawStale([restored.mailbox])
    expect(vi.getTimerCount()).toBe(0)

    const transient = (rejection: { kind: string }, handedOverAt?: number) =>
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection,
        ...(handedOverAt ? { handedOverAt } : {})
      })
    expect(
      [
        'providerStartFailed',
        'chatClosed',
        'notSignedIn',
        'unconfirmed',
        'conversationOpenElsewhere'
      ].map((kind) => transient({ kind }))
    ).toEqual([true, false, false, false, true])
    expect(transient({ kind: 'conversationOpenElsewhere' }, 1_700_000_000_000)).toBe(false)
    expect(wireRefusalIsTransientStartFailure({ code: 'agent_session_ownership_unknown' })).toBe(
      true
    )
    expect(wireRefusalIsTransientStartFailure({ code: 'execution_owner_reconciling' })).toBe(true)
    expect(wireRefusalIsTransientStartFailure({ code: 'agent_session_conflict' })).toBe(false)
  })

  function createHostWiredHarness(options?: {
    startRetryDelaysMs?: readonly number[]
    mailHeld?: () => boolean
    agentReady?: () => boolean
    /** The running agent's fence, and the send it was started for. */
    agent?: { fence: number; startedFor?: string }
    /** A relaunch: the same mail and journal under a new delivery. */
    reuse?: {
      db: OrchestrationDb
      journal: Database.Database
      mailbox: string
      message: ReturnType<typeof enqueue>['message']
    }
  }) {
    const reused = options?.reuse
    const db = reused?.db ?? new OrchestrationDb(':memory:')
    openDbs.add(db)
    const directory = mkdtempSync(join(tmpdir(), 'orca-mail-start-retry-'))
    const journal = reused?.journal ?? new Database(':memory:')
    cleanups.push(() => {
      if (!reused) {
        journal.close()
      }
      rmSync(directory, { recursive: true, force: true })
    })
    const target = { sessionId: SESSION_A, epoch: 'epoch' }
    if (!reused) {
      migrateJournalDomainSchema(journal)
      ensureAgentSessionAttachmentClaimTables(journal)
      journal
        .prepare(
          `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
           VALUES(?,'workspace','epoch',1,1)`
        )
        .run(SESSION_A)
    }
    const scope = new JournalSqlScope(journal, SESSION_A, target.epoch)
    // Successful COMMITs on the chat's journal connection: each is a synchronous write on main.
    let commits = 0
    const exec = journal.exec.bind(journal)
    journal.exec = (sql: string) => {
      const result = exec(sql)
      if (sql === 'COMMIT') {
        commits += 1
      }
      return result
    }

    let writerBusy = true
    let startFailure: (() => StructuredAgentSessionStartFailureCause) | null = null
    let startAttempts = 0
    const dispatches: string[] = []
    const sends: { operationId: string; at: number; body: string }[] = []

    const { mailbox, message } = reused ?? enqueue(db, SESSION_A, 'worker finished report')
    const admitToJournal = (operationId: string, body: AgentJournalMessageItem) =>
      runJournalTransaction(journal, () =>
        applyJournalDomainSubmission(
          journal,
          directory,
          target,
          {
            kind: 'submission',
            input: {
              clientMessageId: operationId,
              body,
              payloadFingerprint: agentSessionSendBodyFingerprint(SESSION_A, body),
              fence: 1,
              origin: 'host',
              source: { kind: 'agent' },
              handoverRecorded: true
            }
          },
          {
            identity: {
              sessionId: SESSION_A,
              workspaceId: 'workspace',
              hostId: 'host',
              agent: 'codex',
              providerHandle: codexProviderHandle('thread-1')
            }
          },
          Date.now()
        )
      )
    const settleStart = (operationId: string, cause: StructuredAgentSessionStartFailureCause) =>
      recordStructuredAgentSessionStartFailure(
        {
          fence: 1,
          journal: {
            settleStartFailure: async (input) => {
              runJournalTransaction(journal, () =>
                applyJournalDomainGenerationSettlement(
                  journal,
                  target,
                  { kind: 'start-failure-settle', input },
                  Date.now()
                )
              )
            }
          }
        },
        { startKey: `generation-${operationId}`, ...structuredAgentSessionStartFailure(cause) },
        operationId
      )
    const delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) => {
        const run = handle.startsWith('run:') ? db.runs.getRun(handle.slice(4)) : null
        const owner = run ? currentRunCoordinatorOrcaSessionId(run) : null
        return owner ? { sessionId: owner, dispatchId: null } : null
      },
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Worker', agent: null }),
      ...(options?.startRetryDelaysMs ? { startRetryDelaysMs: options.startRetryDelaysMs } : {}),
      host: {
        currentFence: () => options?.agent?.fence ?? 1,
        agentStartedFor: () => options?.agent?.startedFor,
        watchJournal: () => () => {},
        withdraw: async () => ({ kind: 'withdrawn' }),
        wakeQueue: () => {},
        ...(options?.mailHeld ? { mailHeld: () => options.mailHeld?.() ?? false } : {}),
        ...(options?.agentReady ? { agentReady: () => options.agentReady?.() ?? false } : {}),
        observe: async (_sessionId, operationId) =>
          readJournalDomainMailObservation(scope, {
            mailbox_handle: mailbox,
            message_id: message.id,
            session_id: SESSION_A,
            operation_id: operationId
          }).state,
        observeMail: async (attempt) => readJournalDomainMailObservation(scope, attempt),
        send: async ({ operationId, body, stillOwed, admitted }) => {
          if (!stillOwed()) {
            return { kind: 'obsolete' }
          }
          sends.push({ operationId, at: Date.now(), body: JSON.stringify(body) })
          admitToJournal(operationId, body)
          admitted?.()
          startAttempts += 1
          if (startFailure) {
            await settleStart(operationId, startFailure())
            return { kind: 'sent', state: 'rejected' }
          }
          if (writerBusy) {
            const error = new AgentSessionAcquisitionExitProvenError(
              new AgentSessionStartFailure(
                new AgentSessionAcquisitionRefusal(
                  'thread already has an active writer',
                  'conversationOpenElsewhere'
                ),
                'never'
              )
            )
            const failed = failedAcquisitionRefusal(error, { record: null, newSession: false })
            if (!failed) {
              throw new Error('expected acquisition refusal for conversationOpenElsewhere')
            }
            const outcome = structuredAgentSessionStartRefused(failed.refusal, error, {
              aborted: false,
              expired: false
            })
            if (outcome.ok) {
              throw new Error('expected failed start outcome')
            }
            await settleStart(operationId, refusedStructuredAgentSessionStart(null, outcome).cause)
            return { kind: 'sent', state: 'rejected' }
          }
          dispatches.push(operationId)
          runJournalTransaction(journal, () =>
            applyJournalDomainDispatch(
              journal,
              target,
              {
                kind: 'dispatch',
                input: {
                  state: 'accepted',
                  clientMessageId: operationId,
                  fence: 1,
                  providerIdentity: null
                }
              },
              Date.now()
            )
          )
          return { kind: 'sent', state: 'accepted' }
        }
      }
    })
    const waitSettled = async () => {
      for (let round = 0; round < 4; round += 1) {
        await delivery.afterPass(mailbox, async () => undefined)
        await Promise.resolve()
      }
    }
    const runId = mailbox.slice('run:'.length)
    const post = (body: string) =>
      db.messages.insertMessage({ runId, from: 'worker-2', to: mailbox, subject: 'Update', body })
    const unread = () =>
      Number(
        db.db
          .prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle=? AND read=0')
          .get(mailbox)?.n
      )
    const readHistory = () =>
      readJournalDomainHistoryPage(journal, { sessionId: SESSION_A, direction: 'tail' }).page
    /** A card an earlier pass sent and the chat rejected: its rows reserved, its journal settled. */
    const seedRejected = async (
      messageIds: readonly string[],
      cause: StructuredAgentSessionStartFailureCause
    ) => {
      const operationId = structuredMailCardIdOf(mintAgentSessionOperationId(Date.now()))
      const rows = messageIds.map((messageId, index) => ({
        mailbox_handle: mailbox,
        message_id: messageId,
        session_id: SESSION_A,
        operation_id: index === 0 ? operationId : structuredMailCardMemberId(operationId, index),
        minted_at_ms: Date.now()
      }))
      rows.forEach((row) => db.structuredMailSends.reserveStructuredMailSend(row))
      db.structuredMailSends.moveStructuredMailSends(rows, operationId)
      admitToJournal(operationId, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `card ${operationId}` }]
      })
      await settleStart(operationId, cause)
      return operationId
    }
    return {
      db,
      journal,
      delivery,
      mailbox,
      message,
      dispatches,
      sends,
      post,
      unread,
      readHistory,
      seedRejected,
      commits: () => commits,
      startAttempts: () => startAttempts,
      setStartFailure: (next: (() => StructuredAgentSessionStartFailureCause) | null) => {
        startFailure = next
      },
      setWriterBusy: (busy: boolean) => {
        writerBusy = busy
      },
      waitSettled
    }
  }

  it('retries pre-handover conversationOpenElsewhere through the host start-attempt seam and delivers once after backoff', async () => {
    const refusal = new AgentSessionAcquisitionRefusal(
      'thread already has an active writer',
      'conversationOpenElsewhere'
    )
    expect(startupAcquisitionRefusal(new AgentSessionStartFailure(refusal, 'never'))).toBe(refusal)

    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })

    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()

    expect(h.startAttempts()).toBe(1)
    expect(h.dispatches).toEqual([])
    expect(h.db.inbox.getMessageById(h.message.id)!.read).toBe(0)
    const firstRow = h.db.structuredMailSends.getStructuredMailSend(h.mailbox, h.message.id)
    expect(firstRow).toBeDefined()
    const afterFirst = h.readHistory()
    expect(afterFirst.submissions).toHaveLength(1)
    expect(afterFirst.submissions[0]).toMatchObject({
      clientMessageId: firstRow!.operation_id,
      dispatchState: 'rejected',
      rejection: { kind: 'conversationOpenElsewhere' }
    })
    expect(afterFirst.submissions[0]!.handedOverAt).toBeUndefined()

    h.setWriterBusy(false)
    await vi.advanceTimersByTimeAsync(DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS[0]!)
    await h.waitSettled()

    expect(h.startAttempts()).toBe(2)
    expect(h.dispatches).toHaveLength(1)
    expect(h.dispatches[0]).not.toBe(firstRow!.operation_id)
    expect(h.db.inbox.getMessageById(h.message.id)!.read).toBe(1)
    expect(h.db.structuredMailSends.getStructuredMailSend(h.mailbox, h.message.id)).toBeUndefined()
    const afterSecond = h.readHistory()
    expect(afterSecond.submissions.map((submission) => submission.dispatchState)).toEqual([
      'rejected',
      'accepted'
    ])
    expect(afterSecond.submissions[1]!.clientMessageId).toBe(h.dispatches[0])

    // Further clock ticks or redrive passes must not deliver the read report a second time.
    await vi.advanceTimersByTimeAsync(1_000_000)
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    expect(h.startAttempts()).toBe(2)
    expect(h.dispatches).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  type FailureCause = Extract<StructuredAgentSessionStartFailureCause, { failure: unknown }>
  // The chat's custom model provider is gone: Codex answers the start with a final error and exits.
  const missingProvider = (): FailureCause => ({
    failure: codexStartFailure(
      new CodexAppServerRequestError('thread/start', -32600, 'model provider `gone` not found'),
      true
    ).fact
  })
  // Codex exited while starting, with no answer: the same kind, and a start that may run again.
  const exitedWhileStarting = (): FailureCause => ({
    failure: codexStartFailure(new CodexAppServerExitError('codex app-server exited')).fact
  })

  it('announces a failed mail launch once across backoff and slow probes, then announces a changed refusal', async () => {
    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const failures: (string | undefined)[] = []
    const read = () => {
      const context = new JournalSqlStatusContext(
        new JournalSqlScope(h.journal, SESSION_A, 'epoch')
      )
      const state = withHostTurnEnd(readJournalSqlStatusState(context, 1))
      expect(state.latestRequest?.kind).toBe('refused-send')
      expect(state.summary.turnOutcome).toBe('failure')
      if (!state.quiet) {
        failures.push(state.turnFailure?.kind)
      }
    }
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    read()
    for (const delay of DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay)
      await h.waitSettled()
      read()
    }
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    await h.waitSettled()
    read()
    h.setStartFailure(() => ({ failure: { kind: 'launchPreparationFailed' } }))
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    await h.waitSettled()
    read()
    expect(h.unread()).toBe(1)
    expect(failures).toEqual(['conversationOpenElsewhere', 'launchPreparationFailed'])
  })

  it('delivers every parked report once when a coordinator recovers after the last backoff', async () => {
    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const failed = (): FailureCause => ({ failure: { kind: 'launchPreparationFailed' } })
    await h.seedRejected([h.message.id], failed())
    await h.seedRejected([h.post('second report').id], failed())
    h.setStartFailure(failed)
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(h.unread()).toBe(2)

    h.setStartFailure(null)
    h.setWriterBusy(false)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(h.unread()).toBe(0)
    expect(h.dispatches).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('probes earlier rejected cards oldest first, one card per wave, stops at a final answer and drains when the agent runs', async () => {
    let ready = false
    const h = createHostWiredHarness({ agentReady: () => ready })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    // Cards a build without the final verdict sent: rows that cannot say why the start failed.
    const legacy = (): StructuredAgentSessionStartFailureCause => ({
      failure: { kind: 'providerStartFailed' }
    })
    const folded = [h.post('a'), h.post('b'), h.post('c')].map(({ id }) => id)
    const oldest = await h.seedRejected(folded, legacy())
    for (let index = 0; index < 30; index += 1) {
      await h.seedRejected([h.post(`single ${index}`).id], legacy())
    }
    h.setStartFailure(exitedWhileStarting)
    const seeded = h.commits()

    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    expect(h.sends).toEqual([])
    await vi.advanceTimersByTimeAsync(DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS[0]!)
    await h.waitSettled()
    expect(h.sends).toHaveLength(1)
    // The oldest card goes whole, under one new id.
    const probe = h.sends[0]!.operationId
    expect(probe).not.toBe(oldest)
    expect(
      folded.map(
        (id) => h.db.structuredMailSends.getStructuredMailSend(h.mailbox, id)?.operation_id
      )
    ).toEqual([probe, probe, probe])

    await vi.advanceTimersByTimeAsync(DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS[1]!)
    await h.waitSettled()
    expect(h.sends).toHaveLength(2)

    // The provider's answer turns final: nothing more is sent, and no timer waits.
    h.setStartFailure(missingProvider)
    await vi.advanceTimersByTimeAsync(DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS[2]!)
    await h.waitSettled()
    await vi.advanceTimersByTimeAsync(1_000_000)
    h.post('after final')
    h.delivery.onJournalActivity(SESSION_A)
    await h.waitSettled()
    expect({
      sends: h.sends.length,
      commits: h.commits() - seeded,
      timers: vi.getTimerCount()
    }).toEqual({ sends: 3, commits: 6, timers: 0 })

    // A probe the running agent accepts releases the backlog.
    ready = true
    h.setStartFailure(null)
    h.setWriterBusy(false)
    h.delivery.statusChanged(SESSION_A, 'idle')
    h.delivery.onJournalActivity(SESSION_A)
    await h.waitSettled()
    expect(h.unread()).toBe(0)
    expect(h.dispatches).toHaveLength(h.sends.length - 3)
  })

  it.each(['before', 'after'] as const)(
    "does not let a signed-out agent that mail's own resend started release it, its start seen %s the refusal",
    async (startSeen) => {
      const agent: { fence: number; startedFor?: string } = { fence: 1 }
      let ready = true
      const h = createHostWiredHarness({ agentReady: () => ready, agent })
      let unseenStart = false
      const showStart = () => {
        unseenStart = false
        ready = false
        h.delivery.statusChanged(SESSION_A, 'working')
        ready = true
        h.delivery.statusChanged(SESSION_A, 'idle')
      }
      const startAgent = (startedFor: string | undefined) => {
        agent.fence += 1
        agent.startedFor = startedFor
      }
      // The agent running first refuses; each later send replaces the one that refused.
      h.setStartFailure(() => {
        if (h.sends.length > 1 && h.sends.length < 8) {
          startAgent(h.sends.at(-1)!.operationId)
          if (startSeen === 'before') {
            showStart()
          } else {
            unseenStart = true
          }
        }
        return { failure: { kind: 'notSignedIn' } }
      })
      const settle = async () => {
        for (let round = 0; round < 8; round += 1) {
          await h.waitSettled()
          if (unseenStart) {
            showStart()
          }
          h.delivery.onJournalActivity(SESSION_A)
        }
        await h.waitSettled()
      }

      h.delivery.statusChanged(SESSION_A, 'idle')
      h.delivery.deliverForHandle(h.mailbox)
      await settle()
      expect(h.sends).toHaveLength(2)

      // A start mail did not cause releases the mail once.
      startAgent('a-person-send')
      showStart()
      await settle()
      expect(h.sends).toHaveLength(3)

      h.setStartFailure(null)
      h.setWriterBusy(false)
      startAgent(undefined)
      showStart()
      await settle()
      expect(h.sends).toHaveLength(4)
      expect(h.unread()).toBe(0)
    }
  )
})
