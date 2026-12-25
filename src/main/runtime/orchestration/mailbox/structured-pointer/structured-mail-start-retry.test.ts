import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isStructuredAgentSessionStartFailureRow } from '../../../../../shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { latestStructuredAgentSessionRequest } from '../../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { agentSessionSendBodyFingerprint } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  dispatchRejectedByTransientStartFailure,
  wireRefusalIsTransientStartFailure
} from '../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { projectStructuredAgentSessionMessageRows } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { projectStructuredItemsToNativeChat } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { runJournalTransaction } from '../../../../native-chat/agent-session-journal/database/journal-database'
import { applyJournalDomainDispatch } from '../../../../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainGenerationSettlement } from '../../../../native-chat/agent-session-journal/item-lifecycle/journal-domain-generation-settlement'
import { readJournalDomainHistoryPage } from '../../../../native-chat/agent-session-journal/history/journal-domain-history-page'
import { readJournalDomainMailObservation } from '../../../../native-chat/agent-session-journal/submissions/journal-domain-mail-observation'
import { migrateJournalDomainSchema } from '../../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { JournalSqlScope } from '../../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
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
import {
  agentSessionStartFailure,
  AgentSessionStartFailure
} from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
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
  const run = db.createRun({
    objective: 'retry-test',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: sessionId
  })
  const mailbox = `run:${run.id}`
  const message = db.insertMessage({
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
      const run = handle.startsWith('run:') ? db.getRun(handle.slice(4)) : null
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

describe('structured mail bounded start-failure retries', () => {
  it('retries transient rejected sends even after a parked detached-fence resend and delivers on recovery', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.add(db)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { mailbox, message } = enqueue(db, SESSION_A, 'item answer payload')
    const h = createHarness(db, [100, 300, 900])
    let attempt = 0
    h.setPlan((op) => {
      attempt += 1
      if (attempt === 1) {
        h.setObs(SESSION_A, op, retryableRejection())
        return { kind: 'sent', state: 'rejected' }
      }
      h.setObs(SESSION_A, op, obs({ kind: 'accepted' }, h.sends.at(-1)?.body))
      return { kind: 'sent', state: 'accepted' }
    })

    await h.drain(mailbox)
    expect(h.sends).toHaveLength(1)
    expect(db.getMessageById(message.id)!.read).toBe(0)

    h.setFence(null)
    await vi.advanceTimersByTimeAsync(110)
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(1)

    h.setFence(2)
    await vi.advanceTimersByTimeAsync(350)
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(2)
    expect(h.sends[1]!.operationId).not.toBe(h.sends[0]!.operationId)
    expect(db.getMessageById(message.id)!.read).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('caps alternating refused/rejected failures, skips restored-only rows at boot, and classifies refusals accurately', async () => {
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
    expect(vi.getTimerCount()).toBe(0)

    const restored = enqueue(db, SESSION_B, 'restored after restart')
    offerRestoredMailOnlyToRunningAgent(restored.mailbox)
    restoredHandles.add(restored.mailbox)
    db.reserveStructuredMailSend({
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
        const run = handle.startsWith('run:') ? db.getRun(handle.slice(4)) : null
        const owner = run ? currentRunCoordinatorOrcaSessionId(run) : null
        return owner ? { sessionId: owner, dispatchId: null } : null
      },
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Worker', agent: null }),
      ...(options?.startRetryDelaysMs ? { startRetryDelaysMs: options.startRetryDelaysMs } : {}),
      host: {
        currentFence: () => 1,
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
      db.insertMessage({ runId, from: 'worker-2', to: mailbox, subject: 'Update', body })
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
      rows.forEach((row) => db.reserveStructuredMailSend(row))
      db.moveStructuredMailSends(rows, operationId)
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
    expect(h.db.getMessageById(h.message.id)!.read).toBe(0)
    const firstRow = h.db.getStructuredMailSend(h.mailbox, h.message.id)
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
    expect(h.db.getMessageById(h.message.id)!.read).toBe(1)
    expect(h.db.getStructuredMailSend(h.mailbox, h.message.id)).toBeUndefined()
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

  it('stops retrying conversationOpenElsewhere after the 5-retry budget and leaves the final unsent row and failed verdict visible', async () => {
    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })

    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    expect(h.startAttempts()).toBe(1)

    for (const delayMs of DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delayMs)
      await h.waitSettled()
    }
    await vi.advanceTimersByTimeAsync(1_000_000)
    await h.waitSettled()

    const totalExpectedAttempts = 1 + DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS.length
    expect(h.startAttempts()).toBe(totalExpectedAttempts)
    expect(h.dispatches).toEqual([])
    expect(h.db.getMessageById(h.message.id)!.read).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    const snapshot = h.readHistory()
    expect(snapshot.submissions).toHaveLength(totalExpectedAttempts)
    for (const submission of snapshot.submissions) {
      expect(submission).toMatchObject({
        dispatchState: 'rejected',
        rejection: { kind: 'conversationOpenElsewhere' }
      })
      expect(submission.handedOverAt).toBeUndefined()
    }

    const finalReservation = h.db.getStructuredMailSend(h.mailbox, h.message.id)
    expect(finalReservation?.operation_id).toBe(snapshot.submissions.at(-1)!.clientMessageId)

    const projected = projectStructuredAgentSessionMessageRows(
      snapshot.items,
      [],
      snapshot.submissions,
      projectStructuredItemsToNativeChat
    )
    expect(projected.output.filter((row) => row.unsent === true)).toHaveLength(1)
    expect(
      projected.output.filter((row) => isStructuredAgentSessionStartFailureRow(row.id))
    ).toHaveLength(1)
    expect(latestStructuredAgentSessionRequest(snapshot.items, snapshot.submissions)).toMatchObject(
      {
        kind: 'refused-send',
        outcome: 'failure'
      }
    )
  })

  it('holds conversationOpenElsewhere retries while mailHeld is active and resumes from the kept budget', async () => {
    let held = false
    const h = createHostWiredHarness({
      startRetryDelaysMs: [100, 200],
      mailHeld: () => held
    })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })

    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    expect(h.startAttempts()).toBe(1)
    expect(vi.getTimerCount()).toBe(1)

    held = true
    await vi.advanceTimersByTimeAsync(500)
    await h.waitSettled()
    expect(h.startAttempts()).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    held = false
    h.setWriterBusy(false)
    h.delivery.onJournalActivity(SESSION_A)
    await h.waitSettled()
    expect(h.startAttempts()).toBe(1)

    // Budget count was preserved while held, so the second delay (200ms) governs the retry.
    await vi.advanceTimersByTimeAsync(150)
    await h.waitSettled()
    expect(h.startAttempts()).toBe(1)

    await vi.advanceTimersByTimeAsync(50)
    await h.waitSettled()
    expect(h.startAttempts()).toBe(2)
    expect(h.dispatches).toHaveLength(1)
    expect(h.db.getMessageById(h.message.id)!.read).toBe(1)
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

  it('sends a chat whose agent cannot start one card, holds its mail across edges and relaunch, and drains once the agent runs', async () => {
    // Any adapter's final answer marks it; an exit with no answer does not.
    expect(
      [agentSessionStartFailure(new Error('x'), () => 'final'), exitedWhileStarting()].map((f) =>
        'fact' in f ? f.fact.startFinal : f.failure.startFinal
      )
    ).toEqual([true, undefined])

    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    for (let index = 0; index < 40; index += 1) {
      h.post(`report ${index}`)
    }
    h.setStartFailure(missingProvider)
    const seeded = h.commits()

    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    // Past every retry delay, with journal activity, more mail and a reopen whose agent did not run.
    for (const delayMs of DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delayMs)
      h.post('late report')
      h.delivery.onJournalActivity(SESSION_A)
      h.delivery.deliverForHandle(h.mailbox)
      await h.waitSettled()
    }
    h.delivery.statusChanged(SESSION_A, 'idle')
    h.delivery.onJournalActivity(SESSION_A)
    await h.waitSettled()

    expect({
      sends: h.sends.length,
      commits: h.commits() - seeded,
      timers: vi.getTimerCount()
    }).toEqual({ sends: 1, commits: 2, timers: 0 })
    expect(h.unread()).toBe(46)
    expect(h.readHistory().submissions).toMatchObject([
      { dispatchState: 'rejected', rejection: { kind: 'providerStartFailed', startFinal: true } }
    ])

    // Relaunched over the same mail and journal: still nothing sent.
    let ready = false
    const relaunched = createHostWiredHarness({
      reuse: { db: h.db, journal: h.journal, mailbox: h.mailbox, message: h.message },
      agentReady: () => ready
    })
    relaunched.setStartFailure(missingProvider)
    relaunched.delivery.withdrawStale()
    await relaunched.waitSettled()
    expect(relaunched.sends).toEqual([])
    expect(vi.getTimerCount()).toBe(0)

    // The user fixes the provider and the agent comes up: the held card goes first, then the rest.
    ready = true
    relaunched.setStartFailure(null)
    relaunched.setWriterBusy(false)
    relaunched.delivery.statusChanged(SESSION_A, 'idle')
    relaunched.delivery.onJournalActivity(SESSION_A)
    await relaunched.waitSettled()
    expect(relaunched.unread()).toBe(0)
    expect(relaunched.dispatches[0]).toBe(relaunched.sends[0]!.operationId)
    expect(relaunched.dispatches.length).toBe(relaunched.sends.length)
    expect(new Set(relaunched.dispatches).size).toBe(relaunched.dispatches.length)
  })

  it('retries a persistent transient start failure on the shared budget, one send per wave', async () => {
    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    h.setStartFailure(exitedWhileStarting)
    const seeded = h.commits()
    const started = Date.now()

    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    for (let second = 0; second < 1_200; second += 5) {
      await vi.advanceTimersByTimeAsync(5_000)
      // Mail arriving while the budget is pending waits behind it.
      if (second % 50 === 0 && second < 950) {
        h.post('more mail')
        h.delivery.onJournalActivity(SESSION_A)
      }
      await h.waitSettled()
    }

    expect({
      at: h.sends.map(({ at }) => (at - started) / 1_000),
      commits: h.commits() - seeded,
      timers: vi.getTimerCount()
      // Six waves; once the budget is spent the mail that waited behind it goes once.
    }).toEqual({ at: [0, 10, 40, 130, 400, 1_000, 1_000], commits: 14, timers: 0 })

    // A spent budget holds nothing: the next arrival goes once, and a failure arms no timer.
    h.post('after the budget')
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    expect({ sends: h.sends.length, timers: vi.getTimerCount() }).toEqual({ sends: 8, timers: 0 })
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
    expect(folded.map((id) => h.db.getStructuredMailSend(h.mailbox, id)?.operation_id)).toEqual([
      probe,
      probe,
      probe
    ])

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

  it('probes a final refusal once per agent that comes up, and delivers once a relaunch is fixed', async () => {
    let status: string | null = 'idle'
    const h = createHostWiredHarness({ agentReady: () => status !== null })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const sendsAfter = async (statuses: readonly (string | null)[]) => {
      for (status of statuses) {
        h.delivery.statusChanged(SESSION_A, status)
        h.delivery.onJournalActivity(SESSION_A)
        await h.waitSettled()
      }
      return h.sends.length
    }
    h.setStartFailure(missingProvider)
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    // An agent that stays up after refusing (omp on a removed model) moves status with each resend;
    // it then stops and relaunches, still refusing, three times.
    const up = ['working', 'idle', 'working', 'idle']
    const refused = await sendsAfter([...up, null, ...up, null, ...up, null, ...up, null])
    h.setStartFailure(null)
    h.setWriterBusy(false)
    expect([refused, await sendsAfter(['idle']), h.unread()]).toEqual([5, 6, 0])
  })

  it('releases a final hold when the agent came up before the hold was recorded, in order', async () => {
    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    h.setStartFailure(missingProvider)
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    expect(h.sends).toHaveLength(1)

    // Relaunched with the provider fixed, the agent reported running before the first settle.
    const relaunched = createHostWiredHarness({
      reuse: { db: h.db, journal: h.journal, mailbox: h.mailbox, message: h.message },
      agentReady: () => true
    })
    relaunched.setWriterBusy(false)
    relaunched.delivery.statusChanged(SESSION_A, 'idle')
    const newer = relaunched.post('newer mail')
    relaunched.delivery.withdrawStale()
    await relaunched.waitSettled()
    relaunched.delivery.onJournalActivity(SESSION_A)
    await relaunched.waitSettled()
    expect(relaunched.unread()).toBe(0)
    // The released older card goes before the newer mail.
    expect(
      relaunched.sends.map(({ body }) => [body.includes(h.message.id), body.includes(newer.id)])[0]
    ).toEqual([true, false])
  })
})
