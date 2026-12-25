import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  orchestrationMailNotice,
  readAgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { MAX_PROMPT_BYTES } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import type {
  JournalMailAttempt,
  JournalMailObservation
} from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import { OrchestrationDb } from '../../db/orchestration-db'
import { handOverCoordinatorChatRuns } from '../../db/runs/run-coordinator-handover'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods } from '../../../rpc/core'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import type {
  StructuredMailboxPointerHost,
  StructuredPointerSendOutcome
} from './structured-mailbox-pointer-host-contract'

const SESSION_A = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
const SESSION_B = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
const SESSION_C = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a03')
const FIXED_NOW_MS = 1_700_000_000_000

type RecordedSend = {
  sessionId: string
  operationId: string
  body: AgentJournalMessageItem
  text: string
  isWhole: boolean
}

type SendPlan = (input: {
  sessionId: string
  operationId: string
  body: AgentJournalMessageItem
  stillOwed: () => boolean
}) => Promise<StructuredPointerSendOutcome> | StructuredPointerSendOutcome

const tempDirs: string[] = []
const openDbs = new Set<OrchestrationDb>()

function closeDb(db: OrchestrationDb): void {
  if (openDbs.delete(db)) {
    db.close()
  }
}

afterEach(() => {
  for (const db of openDbs) {
    closeDb(db)
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function openDb(dbPath: (string & {}) | ':memory:' = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(dbPath)
  openDbs.add(db)
  return db
}

function makeTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-sta15763-'))
  tempDirs.push(dir)
  return path.join(dir, 'orchestration.db')
}

function textOf(body: AgentJournalMessageItem): string {
  const block = body.blocks[0]
  return block?.type === 'text' ? block.text : ''
}

function isWholeBody(body: AgentJournalMessageItem): boolean {
  const notice = orchestrationMailNotice(readAgentMessageSource(body.from))
  return Boolean(notice?.messages.some((m) => m.content !== undefined))
}

function createHarness(
  db: OrchestrationDb,
  options?: {
    unresolvedCustody?: (mailboxHandle: string) => 'elsewhere' | 'unverifiable'
    resolveOverride?: (mailboxHandle: string) => { sessionId: string; dispatchId: null } | null
    reportItem?: () => Promise<null>
  }
) {
  const sends: RecordedSend[] = []
  const observations = new Map<string, JournalMailObservation>()
  const watchers = new Map<string, Set<() => void>>()
  let sendPlan: SendPlan = () => ({ kind: 'sent', state: 'unknown' })

  const host: StructuredMailboxPointerHost = {
    send: async (input) => {
      const record: RecordedSend = {
        sessionId: input.sessionId,
        operationId: input.operationId,
        body: input.body,
        text: textOf(input.body),
        isWhole: isWholeBody(input.body)
      }
      sends.push(record)
      const outcome = await sendPlan(input)
      // A send the chat accepted is observed accepted, unless a test says otherwise.
      const key = `${input.sessionId}:${input.operationId}`
      if (outcome.kind === 'sent' && outcome.state === 'accepted' && !observations.has(key)) {
        observations.set(key, {
          epoch: '',
          state: { kind: 'accepted' },
          body: null,
          withdrawal: 'unknown'
        })
      }
      return outcome
    },
    observe: async (sessionId, operationId) => {
      const obs = observations.get(`${sessionId}:${operationId}`)
      return obs?.state ?? { kind: 'unknown' }
    },
    observeMail: async (attempt: JournalMailAttempt) => {
      return (
        observations.get(`${attempt.session_id}:${attempt.operation_id}`) ?? {
          epoch: '',
          state: { kind: 'unknown' },
          body: null,
          withdrawal: 'unknown'
        }
      )
    },
    wakeQueue: () => {},
    withdraw: async (sessionId, operationId) => {
      const obs = observations.get(`${sessionId}:${operationId}`)
      return obs?.state ?? { kind: 'unknown' }
    },
    currentFence: () => 1,
    watchJournal: (sessionId, onActivity) => {
      let set = watchers.get(sessionId)
      if (!set) {
        set = new Set()
        watchers.set(sessionId, set)
      }
      set.add(onActivity)
      return () => {
        set?.delete(onActivity)
      }
    }
  }

  let currentDb: OrchestrationDb = db
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => currentDb,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (mailboxHandle) => {
      if (options?.resolveOverride) {
        return options.resolveOverride(mailboxHandle)
      }
      if (!mailboxHandle.startsWith('run:')) {
        return null
      }
      const run = currentDb.getRun(mailboxHandle.slice('run:'.length))
      const owner = run ? currentRunCoordinatorOrcaSessionId(run) : null
      return owner ? { sessionId: owner, dispatchId: null } : null
    },
    unresolvedCustody: options?.unresolvedCustody,
    reportItem: options?.reportItem,
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    host
  })

  const waitForIdle = async (mailboxHandle: string) => {
    await vi.waitFor(() => {
      expect(delivery.handingOver(mailboxHandle)).toBe(false)
    })
    // Allow any queued redeliver microtask to start, then wait for it to finish too.
    await Promise.resolve()
    await Promise.resolve()
    await vi.waitFor(() => {
      expect(delivery.handingOver(mailboxHandle)).toBe(false)
    })
  }

  const drain = async (mailboxHandle: string) => {
    delivery.deliverForHandle(mailboxHandle)
    await waitForIdle(mailboxHandle)
  }

  const triggerJournal = async (sessionId: string, mailboxHandle: string) => {
    for (const cb of watchers.get(sessionId) ?? []) {
      cb()
    }
    await waitForIdle(mailboxHandle)
  }

  return {
    sends,
    observations,
    delivery,
    setDb: (next: OrchestrationDb) => {
      currentDb = next
    },
    setSendPlan: (plan: SendPlan) => {
      sendPlan = plan
    },
    setObservation: (
      sessionId: string,
      operationId: string,
      observation: JournalMailObservation
    ) => {
      observations.set(`${sessionId}:${operationId}`, observation)
    },
    drain,
    triggerJournal
  }
}

function createRunAndMessage(
  db: OrchestrationDb,
  owner: OrcaSessionId,
  body = 'secret-whole-body-payload'
) {
  const run = db.createRun({
    objective: 'STA-15763 work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: owner
  })
  const mailbox = `run:${run.id}`
  const message = db.insertMessage({
    runId: run.id,
    from: 'term_worker',
    to: mailbox,
    subject: 'Worker finished',
    body
  })
  return { run, mailbox, message }
}

function readWholeOfferOpId(db: OrchestrationDb, messageId: string): string | null {
  return db.getMessageById(messageId)!.whole_offer_operation_id
}

async function checkRunAsSession(
  db: OrchestrationDb,
  sessionId: OrcaSessionId,
  runId: string
): Promise<string[]> {
  const runtime = new OrcaRuntimeService(null)
  runtime.setOrchestrationDb(db)
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
    (entry) => entry.name === 'orchestration.check'
  )
  if (!method || 'stream' in method) {
    throw new Error('orchestration.check method not found')
  }
  const address = formatOrcaSessionAddress(sessionId)
  const parsed = method.params ? method.params.parse({ terminal: address, run: runId }) : undefined
  const result: unknown = await method.handler(parsed, {
    runtime,
    orchestrationCaller: {
      address,
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: sessionId,
      sessionId,
      workspaceId: 'ws_test'
    }
  })
  const rawMessages =
    typeof result === 'object' &&
    result !== null &&
    'messages' in result &&
    Array.isArray(result.messages)
      ? result.messages
      : []
  const ids: string[] = []
  for (const entry of rawMessages) {
    expect(typeof entry).toBe('object')
    expect(entry).not.toBeNull()
    expect(entry).not.toHaveProperty('whole_offer_operation_id')
    if (typeof entry === 'object' && entry !== null && 'id' in entry && 'body' in entry) {
      expect(typeof entry.body).toBe('string')
      expect(String(entry.body)).toContain('secret-whole-body-payload')
      ids.push(String(entry.id))
    }
  }
  return ids
}

function expectPointerSend(send: RecordedSend, messageId: string, bodySnippet: string) {
  expect(send.isWhole).toBe(false)
  expect(send.text).toContain(messageId)
  expect(send.text).toContain('orchestration check')
  expect(send.text).not.toContain(bodySnippet)
}

/** A whole send in doubt while its owner still holds the mail: the owner is pointed at it, and the
 *  pointer in doubt once more, never whole again. */
function expectOwnerPointedTwice(sends: readonly RecordedSend[], owner: string, messageId: string) {
  expect(sends.slice(0, 3).map((send) => [send.sessionId, send.isWhole])).toEqual([
    [owner, true],
    [owner, false],
    [owner, false]
  ])
  for (const send of sends.slice(1, 3)) {
    expectPointerSend(send, messageId, 'secret-whole-body-payload')
  }
}

describe('STA-15763: an in-doubt whole send is never injected whole again', () => {
  it('move-first: A gets M whole (pending -> bindRun B -> settle unknown), B gets a pointer and check returns M', async () => {
    const db = openDb()
    const { run, mailbox, message } = createRunAndMessage(db, SESSION_A)
    const h = createHarness(db)

    // A gets M whole; outcome is pending so the send stays held until handover.
    h.setSendPlan(() => ({ kind: 'sent', state: 'pending' }))
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(1)
    expect(h.sends[0]!.sessionId).toBe(SESSION_A)
    expect(h.sends[0]!.isWhole).toBe(true)
    const firstOpId = h.sends[0]!.operationId

    // Move first via bindRun(B) while A's send is still in flight, then settle as unknown.
    db.bindRun({
      runId: run.id,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION_B
    })
    h.setObservation(SESSION_A, firstOpId, {
      epoch: '',
      state: { kind: 'unknown' },
      body: null,
      withdrawal: 'unknown'
    })
    h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    h.delivery.withdrawStale([mailbox])
    await h.drain(mailbox)

    // B's turn starts from the pointer card via host.send, never whole again.
    expect(h.sends).toHaveLength(2)
    expect(h.sends[1]!.sessionId).toBe(SESSION_B)
    expectPointerSend(h.sends[1]!, message.id, 'secret-whole-body-payload')

    // M stays unread and real orchestration.check as B returns M.
    expect(db.getMessageById(message.id)!.read).toBe(0)
    expect(await checkRunAsSession(db, SESSION_B, run.id)).toEqual([message.id])
    expect(readWholeOfferOpId(db, message.id)).toBe(firstOpId)
  })

  it('settle-first: A gets M whole (unknown), then handOverCoordinatorChatRuns(A->B), B gets a pointer and check returns M', async () => {
    const db = openDb()
    const { run, mailbox, message } = createRunAndMessage(db, SESSION_A)
    const h = createHarness(db)

    h.setSendPlan(() => ({ kind: 'sent', state: 'unknown' }))
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(3)
    expectOwnerPointedTwice(h.sends, SESSION_A, message.id)
    const firstOpId = h.sends[0]!.operationId

    expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)
    h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    await h.drain(mailbox)

    expect(h.sends).toHaveLength(4)
    expect(h.sends[3]!.sessionId).toBe(SESSION_B)
    expectPointerSend(h.sends[3]!, message.id, 'secret-whole-body-payload')
    expect(db.getMessageById(message.id)!.read).toBe(0)
    expect(await checkRunAsSession(db, SESSION_B, run.id)).toEqual([message.id])
    expect(readWholeOfferOpId(db, message.id)).toBe(firstOpId)
  })

  it('restart: reopening the same DB file between steps preserves the marker in both move-first and settle-first', async () => {
    // Move-first across restart
    const dbPath1 = makeTempDbPath()
    const db1a = openDb(dbPath1)
    const { run: run1, mailbox: mailbox1, message: msg1 } = createRunAndMessage(db1a, SESSION_A)
    const h1a = createHarness(db1a)
    h1a.setSendPlan(() => ({ kind: 'sent', state: 'pending' }))
    await h1a.drain(mailbox1)
    const op1 = h1a.sends[0]!.operationId
    db1a.bindRun({
      runId: run1.id,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION_B
    })
    closeDb(db1a)

    const db1b = openDb(dbPath1)
    const h1b = createHarness(db1b)
    h1b.setObservation(SESSION_A, op1, {
      epoch: '',
      state: { kind: 'unknown' },
      body: null,
      withdrawal: 'unknown'
    })
    h1b.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    await h1b.drain(mailbox1)
    expect(h1b.sends).toHaveLength(1)
    expect(h1b.sends[0]!.sessionId).toBe(SESSION_B)
    expectPointerSend(h1b.sends[0]!, msg1.id, 'secret-whole-body-payload')
    expect(readWholeOfferOpId(db1b, msg1.id)).toBe(op1)

    // Settle-first across restart
    const dbPath2 = makeTempDbPath()
    const db2a = openDb(dbPath2)
    const { mailbox: mailbox2, message: msg2 } = createRunAndMessage(db2a, SESSION_A)
    const h2a = createHarness(db2a)
    h2a.setSendPlan(() => ({ kind: 'sent', state: 'unknown' }))
    await h2a.drain(mailbox2)
    const op2 = h2a.sends[0]!.operationId
    closeDb(db2a)

    const db2b = openDb(dbPath2)
    expect(handOverCoordinatorChatRuns(db2b, SESSION_A, SESSION_B)).toBe(true)
    const h2b = createHarness(db2b)
    h2b.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    await h2b.drain(mailbox2)
    expect(h2b.sends).toHaveLength(1)
    expect(h2b.sends[0]!.sessionId).toBe(SESSION_B)
    expectPointerSend(h2b.sends[0]!, msg2.id, 'secret-whole-body-payload')
    expect(readWholeOfferOpId(db2b, msg2.id)).toBe(op2)
  })

  it.each(['refused', 'unattached', 'obsolete'] as const)(
    'releasing a later pointer attempt (%s) never clears A’s in-doubt marker; next pass stays a pointer',
    async (pointerOutcome) => {
      const db = openDb()
      const { run, mailbox, message } = createRunAndMessage(db, SESSION_A)
      const h = createHarness(db)

      h.setSendPlan(() => ({ kind: 'sent', state: 'unknown' }))
      await h.drain(mailbox)
      const firstOpId = h.sends[0]!.operationId
      expect(h.sends[0]!.isWhole).toBe(true)

      expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)

      let pointerFailedOnce = false
      h.setSendPlan(({ stillOwed }) => {
        if (!pointerFailedOnce) {
          pointerFailedOnce = true
          if (pointerOutcome === 'obsolete') {
            db.bindRun({
              runId: run.id,
              coordinatorHandle: null,
              coordinatorPaneKey: null,
              coordinatorOrcaSessionId: SESSION_C
            })
            stillOwed()
          }
          return { kind: pointerOutcome }
        }
        return { kind: 'sent', state: 'accepted' }
      })
      await h.drain(mailbox)
      if (pointerOutcome !== 'obsolete') {
        await h.triggerJournal(SESSION_B, mailbox)
      }
      await h.drain(mailbox)

      expect(h.sends.length).toBeGreaterThanOrEqual(3)
      expectPointerSend(h.sends[1]!, message.id, 'secret-whole-body-payload')
      const finalSend = h.sends.at(-1)!
      expect(finalSend.sessionId).toBe(pointerOutcome === 'obsolete' ? SESSION_C : SESSION_B)
      expectPointerSend(finalSend, message.id, 'secret-whole-body-payload')
      expect(readWholeOfferOpId(db, message.id)).toBe(firstOpId)
      expect(db.getMessageById(message.id)!.read).toBe(0)
      const ownerAfterPointer = pointerOutcome === 'obsolete' ? SESSION_C : SESSION_B
      expect(await checkRunAsSession(db, ownerAfterPointer, run.id)).toEqual([message.id])
    }
  )

  it.each(['rejected-recovered', 'absent'] as const)(
    'B’s pointer attempt settling %s resends via again as a pointer, never upgrading to whole',
    async (settleMode) => {
      const db = openDb()
      const { mailbox, message } = createRunAndMessage(db, SESSION_A)
      const h = createHarness(db)

      h.setSendPlan(() => ({ kind: 'sent', state: 'unknown' }))
      await h.drain(mailbox)
      const firstOpId = h.sends[0]!.operationId

      expectOwnerPointedTwice(h.sends, SESSION_A, message.id)
      expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)
      h.setSendPlan(() => ({ kind: 'sent', state: 'pending' }))
      await h.drain(mailbox)
      expect(h.sends).toHaveLength(4)
      const bPointerOpId = h.sends[3]!.operationId
      expectPointerSend(h.sends[3]!, message.id, 'secret-whole-body-payload')

      h.setObservation(SESSION_B, bPointerOpId, {
        epoch: '',
        state:
          settleMode === 'rejected-recovered'
            ? { kind: 'rejected', recovered: true, cancelled: false }
            : { kind: 'absent' },
        body: null,
        withdrawal: 'unknown'
      })
      h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
      await h.triggerJournal(SESSION_B, mailbox)
      await h.drain(mailbox)

      expect(h.sends).toHaveLength(5)
      expect(h.sends[4]!.sessionId).toBe(SESSION_B)
      expectPointerSend(h.sends[4]!, message.id, 'secret-whole-body-payload')
      expect(readWholeOfferOpId(db, message.id)).toBe(firstOpId)
      expect(db.getMessageById(message.id)!.read).toBe(0)
    }
  )

  it('A’s own whole attempt rejected + recovered resends whole under a renewed id and moves the marker; refused clears the marker so B gets M whole', async () => {
    const db = openDb()
    const { mailbox, message } = createRunAndMessage(db, SESSION_A)
    const h = createHarness(db)

    h.setSendPlan(() => ({ kind: 'sent', state: 'pending' }))
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(1)
    expect(h.sends[0]!.isWhole).toBe(true)
    const firstOpId = h.sends[0]!.operationId
    expect(readWholeOfferOpId(db, message.id)).toBe(firstOpId)

    // Rejected + recovered -> A resends whole under a renewed id, marker moves.
    h.setObservation(SESSION_A, firstOpId, {
      epoch: '',
      state: { kind: 'rejected', recovered: true, cancelled: false },
      body: null,
      withdrawal: 'unknown'
    })
    h.setSendPlan(() => ({ kind: 'sent', state: 'pending' }))
    await h.triggerJournal(SESSION_A, mailbox)
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(2)
    expect(h.sends[1]!.sessionId).toBe(SESSION_A)
    expect(h.sends[1]!.isWhole).toBe(true)
    const renewedOpId = h.sends[1]!.operationId
    expect(renewedOpId).not.toBe(firstOpId)
    expect(readWholeOfferOpId(db, message.id)).toBe(renewedOpId)

    // Settling the renewed whole attempt as refused clears the marker; B gets M whole.
    h.setObservation(SESSION_A, renewedOpId, {
      epoch: '',
      state: { kind: 'refused' },
      body: null,
      withdrawal: 'unknown'
    })
    expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)
    h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    h.delivery.withdrawStale([mailbox])
    await h.drain(mailbox)

    expect(h.sends).toHaveLength(3)
    expect(h.sends[2]!.sessionId).toBe(SESSION_B)
    expect(h.sends[2]!.isWhole).toBe(true)
    expect(readWholeOfferOpId(db, message.id)).toBe(h.sends[2]!.operationId)
  })

  it('upgrade backfill: an older-shaped DB with an in-flight structured_mail_sends row backfills the marker on open and gives B a pointer after unknown + handover', async () => {
    const dbPath = makeTempDbPath()
    const db1 = openDb(dbPath)
    const { mailbox, message } = createRunAndMessage(db1, SESSION_A)
    const inflightOpId = 'op-inflight-before-upgrade'
    db1.reserveStructuredMailSend({
      mailbox_handle: mailbox,
      message_id: message.id,
      session_id: SESSION_A,
      operation_id: inflightOpId,
      minted_at_ms: FIXED_NOW_MS
    })
    // Simulate an older DB that does not have whole_offer_operation_id yet.
    const cols = db1.db
      .prepare('PRAGMA table_info(messages)')
      .all()
      .map((row) => row.name)
    if (cols.includes('whole_offer_operation_id')) {
      db1.db.exec('ALTER TABLE messages DROP COLUMN whole_offer_operation_id')
    }
    closeDb(db1)

    const db2 = openDb(dbPath)
    expect(readWholeOfferOpId(db2, message.id)).toBe(inflightOpId)

    const h = createHarness(db2)
    h.setObservation(SESSION_A, inflightOpId, {
      epoch: '',
      state: { kind: 'unknown' },
      body: null,
      withdrawal: 'unknown'
    })
    // Settle unknown under A, then hand over to B.
    h.delivery.withdrawStale([mailbox])
    await h.drain(mailbox)
    expect(handOverCoordinatorChatRuns(db2, SESSION_A, SESSION_B)).toBe(true)
    h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    await h.drain(mailbox)

    // A owned it while it was in doubt, so A is pointed at it, and once more for that pointer in
    // doubt; then B, after the handover.
    expect(h.sends.map((send) => send.sessionId)).toEqual([SESSION_A, SESSION_A, SESSION_B])
    for (const send of h.sends) {
      expectPointerSend(send, message.id, 'secret-whole-body-payload')
    }
    expect(readWholeOfferOpId(db2, message.id)).toBe(inflightOpId)
  })

  it('a pointer attempt whose recovered retry becomes whole records the whole marker on the replacing path', async () => {
    const db = openDb()
    const { mailbox, message } = createRunAndMessage(db, SESSION_A)
    const pointerOp = 'op-initial-pointer'
    expect(
      db.reserveStructuredMailSend(
        {
          mailbox_handle: mailbox,
          message_id: message.id,
          session_id: SESSION_A,
          operation_id: pointerOp,
          minted_at_ms: FIXED_NOW_MS
        },
        undefined,
        false
      )
    ).toBe(true)
    expect(readWholeOfferOpId(db, message.id)).toBeNull()

    // Rejected + recovered retry now fits whole and replaces the pointer attempt.
    const h = createHarness(db)
    h.setObservation(SESSION_A, pointerOp, {
      epoch: '',
      state: { kind: 'rejected', recovered: true, cancelled: false },
      body: null,
      withdrawal: 'unknown'
    })
    h.setSendPlan(() => ({ kind: 'sent', state: 'unknown' }))
    h.delivery.withdrawStale([mailbox])
    await h.drain(mailbox)

    expect(h.sends).toHaveLength(3)
    expectOwnerPointedTwice(h.sends, SESSION_A, message.id)
    const wholeRetryOp = h.sends[0]!.operationId
    expect(readWholeOfferOpId(db, message.id)).toBe(wholeRetryOp)

    // Handover after that in-doubt whole retry must give B a pointer, not a second whole body.
    expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)
    h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(4)
    expect(h.sends[3]!.sessionId).toBe(SESSION_B)
    expectPointerSend(h.sends[3]!, message.id, 'secret-whole-body-payload')
  })

  it('upgrade backfill preserves an in-flight send even when messages.to_handle moved to another mailbox', () => {
    const dbPath = makeTempDbPath()
    const db1 = openDb(dbPath)
    const { mailbox, message } = createRunAndMessage(db1, SESSION_A)
    const movedOpId = 'op-inflight-before-move'
    db1.reserveStructuredMailSend({
      mailbox_handle: mailbox,
      message_id: message.id,
      session_id: SESSION_A,
      operation_id: movedOpId,
      minted_at_ms: FIXED_NOW_MS
    })
    // Simulate routing moving to_handle while the prior structured_mail_sends row is still present.
    db1.db.prepare('UPDATE messages SET to_handle = ? WHERE id = ?').run(SESSION_B, message.id)
    db1.db.exec('ALTER TABLE messages DROP COLUMN whole_offer_operation_id')
    closeDb(db1)

    const db2 = openDb(dbPath)
    expect(readWholeOfferOpId(db2, message.id)).toBe(movedOpId)
  })

  it('re-reads whole_offer_operation_id after awaiting reportItem so a concurrent whole offer forces a pointer', async () => {
    const db = openDb()
    const { mailbox, message } = createRunAndMessage(db, SESSION_B)
    const concurrentOp = 'op-concurrent-whole-during-report-item'
    const h = createHarness(db, {
      reportItem: async () => {
        await Promise.resolve()
        db.db
          .prepare('UPDATE messages SET whole_offer_operation_id = ? WHERE id = ?')
          .run(concurrentOp, message.id)
        return null
      }
    })
    h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
    await h.drain(mailbox)

    expect(h.sends).toHaveLength(1)
    expect(h.sends[0]!.sessionId).toBe(SESSION_B)
    expectPointerSend(h.sends[0]!, message.id, 'secret-whole-body-payload')
    expect(readWholeOfferOpId(db, message.id)).toBe(concurrentOp)
  })

  describe('controls', () => {
    it('proven-whole accepted marks M read and sends nothing to B', async () => {
      const db = openDb()
      const { mailbox, message } = createRunAndMessage(db, SESSION_A)
      const h = createHarness(db)

      h.setSendPlan(({ sessionId, operationId, body }) => {
        h.setObservation(sessionId, operationId, {
          epoch: '',
          state: { kind: 'accepted' },
          body,
          withdrawal: 'unknown'
        })
        return { kind: 'sent', state: 'accepted' }
      })
      await h.drain(mailbox)
      expect(db.getMessageById(message.id)!.read).toBe(1)

      expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)
      await h.drain(mailbox)
      expect(h.sends).toHaveLength(1)
    })

    it.each(['refused', 'unattached'] as const)(
      'whole send %s releases the marker so B gets M whole',
      async (kind) => {
        const db = openDb()
        const { mailbox, message } = createRunAndMessage(db, SESSION_A)
        const h = createHarness(db)

        h.setSendPlan(() => ({ kind }))
        await h.drain(mailbox)
        expect(h.sends).toHaveLength(1)
        expect(h.sends[0]!.isWhole).toBe(true)

        expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)
        h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
        await h.drain(mailbox)
        expect(h.sends).toHaveLength(2)
        expect(h.sends[1]!.sessionId).toBe(SESSION_B)
        expect(h.sends[1]!.isWhole).toBe(true)
        expect(h.sends[1]!.text).toContain('secret-whole-body-payload')
        expect(db.getMessageById(message.id)!.read).toBe(0)
      }
    )

    it('person withdrawn while owed marks M read', async () => {
      const db = openDb()
      const { mailbox, message } = createRunAndMessage(db, SESSION_A)
      const h = createHarness(db)

      h.setSendPlan(() => ({ kind: 'sent', state: 'pending' }))
      await h.drain(mailbox)
      const opId = h.sends[0]!.operationId

      h.setObservation(SESSION_A, opId, {
        epoch: '',
        state: { kind: 'withdrawn' },
        body: null,
        withdrawal: 'person'
      })
      await h.triggerJournal(SESSION_A, mailbox)
      expect(db.getMessageById(message.id)!.read).toBe(1)
    })

    it('unavailable custody holds M outstanding instead of retiring or releasing it', async () => {
      const db = openDb()
      const { mailbox, message } = createRunAndMessage(db, SESSION_A)
      let ownerAvailable = true
      const h = createHarness(db, {
        resolveOverride: () => (ownerAvailable ? { sessionId: SESSION_A, dispatchId: null } : null),
        unresolvedCustody: () => 'unverifiable'
      })

      h.setSendPlan(() => ({ kind: 'sent', state: 'pending' }))
      await h.drain(mailbox)
      const opId = h.sends[0]!.operationId

      ownerAvailable = false
      h.setObservation(SESSION_A, opId, {
        epoch: '',
        state: { kind: 'unknown' },
        body: null,
        withdrawal: 'unknown'
      })
      h.delivery.withdrawStale([mailbox])
      await h.drain(mailbox)

      // Still held in structured_mail_sends and still unread.
      expect(db.getStructuredMailSend(mailbox, message.id)?.operation_id).toBe(opId)
      expect(db.getMessageById(message.id)!.read).toBe(0)
    })

    it('oversize message is sent as a pointer only and does not set the whole marker', async () => {
      const db = openDb()
      const hugeBody = 'z'.repeat(MAX_PROMPT_BYTES + 1024)
      const { mailbox, message } = createRunAndMessage(db, SESSION_A, hugeBody)
      const h = createHarness(db)

      h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
      await h.drain(mailbox)
      expect(h.sends).toHaveLength(1)
      expectPointerSend(h.sends[0]!, message.id, 'zzzzzzzz')
      expect(readWholeOfferOpId(db, message.id) ?? null).toBeNull()
    })

    it('a never-offered pointer stamp is repointed to B on handover', async () => {
      const db = openDb()
      const { mailbox, message } = createRunAndMessage(db, SESSION_A)
      db.markAsDelivered([message.id], mailbox)
      expect(handOverCoordinatorChatRuns(db, SESSION_A, SESSION_B)).toBe(true)

      const h = createHarness(db)
      h.setSendPlan(() => ({ kind: 'sent', state: 'accepted' }))
      await h.drain(mailbox)
      expect(h.sends).toHaveLength(1)
      expect(h.sends[0]!.sessionId).toBe(SESSION_B)
      expect(h.sends[0]!.isWhole).toBe(true)
    })
  })
})
