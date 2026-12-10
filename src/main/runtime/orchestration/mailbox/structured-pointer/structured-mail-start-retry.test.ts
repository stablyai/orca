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
import { applyJournalDomainDispatch } from '../../../../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainGenerationSettlement } from '../../../../native-chat/agent-session-journal/journal-domain-generation-settlement'
import { readJournalDomainHistoryPage } from '../../../../native-chat/agent-session-journal/journal-domain-history-page'
import { readJournalDomainMailObservation } from '../../../../native-chat/agent-session-journal/journal-domain-mail-observation'
import { migrateJournalDomainSchema } from '../../../../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { JournalSqlScope } from '../../../../native-chat/agent-session-journal/journal-sql-scope'
import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import { AgentSessionAcquisitionExitProvenError } from '../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { failedAcquisitionRefusal } from '../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-failed-create-refusal'
import { AgentSessionAcquisitionRefusal } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { structuredAgentSessionStartRefused } from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-agent-start'
import {
  startupAcquisitionRefusal,
  structuredAgentSessionStartFailure
} from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { AgentSessionStartFailure } from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import {
  recordStructuredAgentSessionStartFailure,
  refusedStructuredAgentSessionStart
} from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure-row'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import {
  DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS,
  StructuredMailStartRetry
} from '../structured-mail/structured-mail-start-retry'
import { offerMailToAnyAgent, offerRestoredMailOnlyToRunningAgent } from './restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import { retryStructuredMailNow } from './structured-mail-retry-now'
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
        h.setObs(
          SESSION_A,
          op,
          obs({ kind: 'rejected', cancelled: false, recovered: false, retryable: true })
        )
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
        h.setObs(
          SESSION_A,
          op,
          obs({ kind: 'rejected', cancelled: false, recovered: false, retryable: true })
        )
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
    h.setObs(
      SESSION_B,
      'op-restored',
      obs({ kind: 'rejected', cancelled: false, recovered: false, retryable: true })
    )
    await h.delivery.withdrawStale([restored.mailbox])
    expect(vi.getTimerCount()).toBe(0)

    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'providerStartFailed' }
      })
    ).toBe(true)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'chatClosed' }
      })
    ).toBe(false)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'notSignedIn' }
      })
    ).toBe(false)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'unconfirmed' }
      })
    ).toBe(false)
    expect(wireRefusalIsTransientStartFailure({ code: 'agent_session_ownership_unknown' })).toBe(
      true
    )
    expect(wireRefusalIsTransientStartFailure({ code: 'execution_owner_reconciling' })).toBe(true)
    expect(wireRefusalIsTransientStartFailure({ code: 'agent_session_conflict' })).toBe(false)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'conversationOpenElsewhere' }
      })
    ).toBe(true)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'conversationOpenElsewhere' },
        handedOverAt: 1_700_000_000_000
      })
    ).toBe(false)
  })

  function createHostWiredHarness(options?: {
    startRetryDelaysMs?: readonly number[]
    mailHeld?: () => boolean
  }) {
    const db = new OrchestrationDb(':memory:')
    openDbs.add(db)
    const directory = mkdtempSync(join(tmpdir(), 'orca-mail-start-retry-'))
    const journal = new Database(':memory:')
    cleanups.push(() => {
      journal.close()
      rmSync(directory, { recursive: true, force: true })
    })
    const target = { sessionId: SESSION_A, epoch: 'epoch' }
    migrateJournalDomainSchema(journal)
    ensureAgentSessionAttachmentClaimTables(journal)
    journal
      .prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?,'workspace','epoch',1,1)`
      )
      .run(SESSION_A)
    const scope = new JournalSqlScope(journal, SESSION_A, target.epoch)

    let writerBusy = true
    let startAttempts = 0
    const dispatches: string[] = []

    const { mailbox, message } = enqueue(db, SESSION_A, 'worker finished report')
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
          admitted?.()
          startAttempts += 1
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
            const startFailure = refusedStructuredAgentSessionStart(null, outcome)
            await recordStructuredAgentSessionStartFailure(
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
              {
                startKey: `generation-${startAttempts}`,
                ...structuredAgentSessionStartFailure(startFailure.cause)
              },
              operationId
            )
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
      await delivery.afterPass(mailbox, async () => undefined)
      await Promise.resolve()
      await delivery.afterPass(mailbox, async () => undefined)
    }
    const readHistory = () =>
      readJournalDomainHistoryPage(journal, { sessionId: SESSION_A, direction: 'tail' }).page
    return {
      db,
      delivery,
      mailbox,
      message,
      dispatches,
      readHistory,
      startAttempts: () => startAttempts,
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

  async function exhaustedHarness(options?: Parameters<typeof createHostWiredHarness>[0]) {
    const h = createHostWiredHarness(options)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    for (const delayMs of options?.startRetryDelaysMs ??
      DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delayMs)
      await h.waitSettled()
    }
    return h
  }

  const SPENT = 1 + DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS.length

  it("delivers exhausted mail once on a person's Retry and keeps nothing for a second one", async () => {
    const h = await exhaustedHarness()
    expect(h.startAttempts()).toBe(SPENT)

    h.setWriterBusy(false)
    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(true)
    expect(h.startAttempts()).toBe(SPENT + 1)
    expect(h.dispatches).toHaveLength(1)
    expect(h.db.getMessageById(h.message.id)!.read).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(false)
    await vi.advanceTimersByTimeAsync(1_000_000)
    expect(h.startAttempts()).toBe(SPENT + 1)
    expect(h.dispatches).toHaveLength(1)
  })

  it('makes one attempt per Retry while still blocked and keeps one unsent row and one start-failure row', async () => {
    const h = await exhaustedHarness()
    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(true)
    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(true)
    expect(h.startAttempts()).toBe(SPENT + 2)
    expect(h.dispatches).toEqual([])
    expect(vi.getTimerCount()).toBe(0)

    const snapshot = h.readHistory()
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
  })

  it('sends now on a Retry during a pending backoff, and the old timer sends nothing more', async () => {
    const h = createHostWiredHarness()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    h.delivery.deliverForHandle(h.mailbox)
    await h.waitSettled()
    expect(vi.getTimerCount()).toBe(1)

    h.setWriterBusy(false)
    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(true)
    expect(h.startAttempts()).toBe(2)
    expect(h.dispatches).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000_000)
    expect(h.startAttempts()).toBe(2)
  })

  it('retries nothing while mail is held, for restored mail, or during a running pass', async () => {
    let held = false
    const h = await exhaustedHarness({ mailHeld: () => held })
    held = true
    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(false)
    held = false

    offerRestoredMailOnlyToRunningAgent(h.mailbox)
    restoredHandles.add(h.mailbox)
    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(false)
    offerMailToAnyAgent(h.mailbox)

    // A double click: the second Retry finds the first one's pass running.
    const first = retryStructuredMailNow(h.delivery, h.db, SESSION_A)
    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(false)
    await expect(first).resolves.toBe(true)
    expect(h.startAttempts()).toBe(SPENT + 1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends nothing for mail a check read, and leaves no early deadline for a sibling', async () => {
    const h = await exhaustedHarness()
    h.db.markAsRead([h.message.id], { kind: 'shell' })
    h.db.insertMessage({
      runId: h.mailbox.slice('run:'.length),
      from: 'worker-2',
      to: h.mailbox,
      subject: 'Second',
      body: 'sibling report'
    })

    await expect(retryStructuredMailNow(h.delivery, h.db, SESSION_A)).resolves.toBe(true)
    // The sibling's own first send, refused; no immediate resend from a leftover deadline.
    expect(h.startAttempts()).toBe(SPENT + 1)
    expect(h.dispatches).toEqual([])
    expect(h.db.getStructuredMailSend(h.mailbox, h.message.id)).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('arms a Retry only on live state of the same session and never strands its deadline', () => {
    const retry = new StructuredMailStartRetry(() => {}, [10])
    const row = {
      mailbox_handle: 'run:r',
      message_id: 'm',
      session_id: SESSION_A,
      operation_id: 'op',
      minted_at_ms: 0
    }
    expect(retry.retryNow('run:r', SESSION_A, 0)).toBe(false)
    expect(retry.due(row, 0)).toBe(false)
    expect(retry.due(row, 10)).toBe(true)
    expect(retry.due(row, 11)).toBe(false)
    expect(retry.retryNow('run:r', SESSION_B, 20)).toBe(false)
    expect(retry.retryNow('run:r', SESSION_A, 20)).toBe(true)
    // The Retry's settle found nothing retryable (read by a check, or held): its deadline goes.
    retry.keepOnlyRejected('run:r', [], 20)
    expect(retry.due(row, 21)).toBe(false)
    retry.forget('run:r')
  })
})
