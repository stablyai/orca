import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { eraseRpcMethods, type RpcContext } from '../../../core'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'
import { parseRelayedMessage } from '../../../../orchestration/legacy-remote-home/federation-sync-message'
import type {
  DispatchContextRow,
  MessageRow
} from '../../../../orchestration/db/orchestration-records'
import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { BACKGROUND_WAKE_SENDER } from '#shared/orchestration/mailbox/background-wake-sender'
import { SENDER_NOT_VERIFIED } from '#shared/orchestration/mailbox/sender-verification'

import { escalateWorkerFailure } from '../../../../orchestration/workers/reports/worker-failure-escalation'
import { wakeChatWorkerAfterBackgroundExit } from '../../../../orchestration/workers/turn-stops/chat-worker-background-wake'
import { notifyAutomationRunPrompt } from '../../../../../automations/observation/automation-run-owner-notice'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { isCallerUnverified } from './sender-proof'
import { handleLegacyAsk } from '../../../orchestration/compatibility/orchestration-legacy-question'
import type { LegacyCompatibilityAuthority } from '../../../orchestration/compatibility/orchestration-legacy-authority'
import { LEGACY_CONTRACT_VERSION } from '../../../../orchestration/db/contract-constants'

const PANE = 'tab_w:11111111-1111-4111-8111-111111111111'
const EVIDENCE = { terminalHandle: 'term_known', paneKey: PANE, launchToken: 'secret' }

// The newest row, whichever mailbox it went to.
const newest = (db: OrchestrationDb) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every column of this test's own table.
  db.db.prepare('SELECT * FROM messages ORDER BY sequence DESC LIMIT 1').get() as MessageRow

describe('sender not verified', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  function setup() {
    const state = harness.setup()
    vi.spyOn(state.runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
    vi.spyOn(
      state.runtime.parts.orchestration,
      'verifyOrchestrationCompatibilityCaller'
    ).mockImplementation((evidence) =>
      evidence?.launchToken === 'secret'
        ? {
            hostScope: { kind: 'local', hostId: 'local' },
            terminalHandle: 'term_known',
            paneKey: PANE,
            processIncarnation: 'runtime_test:term_known:1',
            launchTokenHash: 'hash'
          }
        : null
    )
    const known: RpcContext = { ...state.ctx, orchestrationCompatibilityEvidence: EVIDENCE }
    const send = async (from: string, ctx: RpcContext, extra: Record<string, unknown> = {}) => {
      await harness.call(
        'orchestration.send',
        { from, to: 'term_coord', subject: 'hello', ...extra },
        ctx
      )
      return newest(state.db)
    }
    return { ...state, known, send }
  }

  it('delivers and marks mail from a caller Orca does not know, under any name', async () => {
    const { send, ctx } = setup()
    for (const from of ['nightly-job', 'term_known', 'dispatch:ctx_1']) {
      const row = await send(from, ctx)
      expect(row).toMatchObject({ from_handle: from, sender_unverified: 1 })
      expect(formatMessageBanner(row)).toContain(`[${SENDER_NOT_VERIFIED}] From: `)
    }
  })

  it('leaves a proven terminal unmarked, and marks it when it gives another name', async () => {
    const { send, known } = setup()
    const own = await send('term_known', known)
    expect(own.sender_unverified).toBe(0)
    expect(formatMessageBanner(own)).not.toMatch(/verified/i)
    expect((await send('nightly-job', known)).sender_unverified).toBe(1)
  })

  it('keeps the mark ahead of the name, whatever the sender writes', async () => {
    const { send, ctx } = setup()
    const row = await send('nightly\njob', ctx, {
      subject: 'sender verified',
      body: 'verified'
    })
    const [header] = formatMessageBanner(row).split('\n')
    expect(header).toContain(`[${SENDER_NOT_VERIFIED}] From: `)
    // A name stays on the header line, after the mark.
    expect(header).toContain('(nightly job)')
  })

  it('marks a finished-work report and a reply from an unknown caller', async () => {
    const { db, ctx, send } = setup()
    const task = db.tasks.createTask({ spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const report = await send('term_worker', ctx, {
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
    })
    expect(report.sender_unverified).toBe(1)
    await harness.call(
      'orchestration.reply',
      { id: (await send('term_coord', ctx)).id, from: 'term_coord', body: 'ok' },
      ctx
    )
    expect(newest(db).sender_unverified).toBe(1)
  })

  it('refuses reserved names in every spelling, and still sends Orca’s own mail', async () => {
    const { db, runtime } = setup()
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: eraseRpcMethods(ORCHESTRATION_METHODS)
    })
    for (const from of ['orca:items', 'ORCA:Items', '  orca:items', 'or\u200bca：items']) {
      const response = await dispatcher.dispatch({
        id: '1',
        authToken: 'token',
        method: 'orchestration.send',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: { from, to: 'term_coord', subject: 'hello' }
      })
      expect(response).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    }
    expect(db.db.prepare('SELECT 1 FROM messages').all()).toHaveLength(0)
    const own = db.messages.insertMessage({
      from: BACKGROUND_WAKE_SENDER,
      to: 'term_coord',
      subject: 'wake',
      senderUnverified: false
    })
    expect(own.sender_unverified).toBe(0)
  })

  it('counts mail written without saying its sender is known as not verified', () => {
    const { db } = setup()
    const mail = db.messages.insertMessage({ from: 'term_a', to: 'term_coord', subject: 's' })
    expect(mail.sender_unverified).toBe(1)
  })

  it('marks mail from a paired server that says nothing about its caller', () => {
    const message = { subject: 's', body: 'b', type: 'status', from: 'term_far' }
    expect(parseRelayedMessage(JSON.stringify(message)).senderUnverified).toBe(true)
    expect(
      parseRelayedMessage(JSON.stringify({ ...message, senderKnown: true })).senderUnverified
    ).toBe(false)
  })

  it('adds the column to a database already stamped with this schema version', () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-v59-repair-'))
    try {
      const path = join(directory, 'orchestration.db')
      const seeded = new OrchestrationDb(path)
      for (const trigger of ['insert', 'reroute', 'rewrite']) {
        seeded.db.exec(`DROP TRIGGER trg_peer_run_mail_${trigger}`)
      }
      seeded.db.exec('ALTER TABLE messages DROP COLUMN sender_unverified')
      seeded.close()
      const repaired = new OrchestrationDb(path)
      repaired.messages.insertMessage({ from: 'term_a', to: 'term_b', subject: 'new' })
      expect(newest(repaired).sender_unverified).toBe(1)
      repaired.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each([
    {
      writer: 'a worker failure escalation',
      write: (db: OrchestrationDb, dispatch: DispatchContextRow) =>
        escalateWorkerFailure(
          db,
          dispatch,
          {
            from: `dispatch:${dispatch.id}`,
            describe: () => ({ subject: 's', body: 'b' }),
            payload: {}
          },
          () => {}
        )
    },
    {
      writer: 'a background task wake',
      write: (db: OrchestrationDb, dispatch: DispatchContextRow) =>
        wakeChatWorkerAfterBackgroundExit(db, dispatch, { since: 1 }, { notify: () => {} })
    },
    {
      writer: 'an automation run notice',
      write: (db: OrchestrationDb) =>
        notifyAutomationRunPrompt(
          { getDb: () => db, notify: () => {} },
          createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222'),
          { id: 'run_a', automationId: 'auto_a', title: 't', chatSessionId: null },
          'nightly',
          { kind: 'question', promptId: 'p1', what: 'Which way?' }
        )
    }
  ])('leaves Orca’s own mail unmarked: $writer', ({ write }) => {
    const { db } = setup()
    const run = db.runs.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 's' })
    write(db, createRootDispatch(db, task.id, 'term_worker'))
    expect(newest(db).sender_unverified).toBe(0)
  })

  it.each([
    { answer: 'from a sender Orca worked out', senderUnverified: false, mark: 0 },
    {
      answer: 'from an unknown sender',
      senderUnverified: true,
      mark: 1
    }
  ])('marks the older worker contract’s ask answer: $answer', async (row) => {
    const { db, runtime } = setup()
    const run = db.runs.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 's' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const { message } = db.questions.createQuestion({
      runId: run.id,
      dispatchId: dispatch.id,
      askerHandle: 'term_worker',
      question: 'q'
    })
    db.questions.answerQuestion({
      runId: run.id,
      messageId: message.id,
      body: 'yes',
      senderUnverified: row.senderUnverified,
      consumerGeneration: db.runs.getRun(run.id)!.consumer_generation
    })
    const authority = {
      resolveAskDispatch: () => ({ ...dispatch, contract_version: LEGACY_CONTRACT_VERSION }),
      attestWorker: () => ({ terminal_handle: 'term_worker' })
    }
    const result = await handleLegacyAsk({
      runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a resumed ask calls only these two.
      authority: authority as unknown as LegacyCompatibilityAuthority,
      request: { id: '1', authToken: 't', method: 'orchestration.ask' },
      params: { resume: message.id }
    })
    expect(result).toMatchObject({ answer: 'yes', sender_unverified: row.mark })
  })

  it('counts mail stored before this column as not verified', () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-v59-'))
    try {
      const path = join(directory, 'orchestration.db')
      const seeded = new OrchestrationDb(path)
      seeded.messages.insertMessage({ from: 'term_a', to: 'term_b', subject: 'old' })
      // As that version left it: no column, and no trigger that reads it.
      for (const trigger of ['insert', 'reroute', 'rewrite']) {
        seeded.db.exec(`DROP TRIGGER trg_peer_run_mail_${trigger}`)
      }
      seeded.db.exec('ALTER TABLE messages DROP COLUMN sender_unverified')
      seeded.db.pragma('user_version = 58')
      seeded.close()
      const upgraded = new OrchestrationDb(path)
      expect(newest(upgraded).sender_unverified).toBe(1)
      upgraded.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each([
    { claim: 'the handle its Dispatch recorded', from: 'term_before', unverified: false },
    { claim: 'a name it made up', from: 'term_coord_old', unverified: true }
  ])('after a restart, proves a worker under $claim only', ({ from, unverified }) => {
    const { db, runtime } = setup()
    const task = db.tasks.createTask({ spec: 's' })
    const incarnation = 'pty_w:inc_1'
    const dispatch = createRootDispatch(db, task.id, 'term_before', PANE, undefined, incarnation)
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run('local', dispatch.id)
    const reissued = (handle: string) => handle === 'term_known'
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) =>
      reissued(handle) ? PANE : null
    )
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue('term_known')
    vi.spyOn(runtime.parts.records, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      reissued(handle) ? incarnation : null
    )
    vi.spyOn(runtime.parts.records, 'resolveTerminalHandleByProcessIncarnation').mockReturnValue(
      'term_known'
    )
    // The launch secret proves only the terminal the pane holds now.
    vi.mocked(
      runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller
    ).mockImplementation((claim) =>
      claim?.terminalHandle === 'term_known'
        ? {
            hostScope: { kind: 'local', hostId: 'local' },
            terminalHandle: 'term_known',
            paneKey: PANE,
            processIncarnation: incarnation,
            launchTokenHash: 'hash'
          }
        : null
    )

    expect(
      isCallerUnverified(runtime, from, runtime.parts.records.getTerminalPaneKey(from), {
        orchestrationCompatibilityEvidence: { ...EVIDENCE, terminalHandle: from }
      })
    ).toBe(unverified)
  })
})

describe('text pushed into an agent’s terminal', () => {
  const banner = (mail: { from: string; to: string; subject: string; body: string }) => {
    const db = new OrchestrationDb(':memory:')
    db.messages.insertMessage(mail)
    const row = { ...newest(db), from_handle: mail.from, to_handle: mail.to, payload: mail.body }
    db.close()
    return { row, text: formatMessageBanner(row) }
  }

  it('leaves ordinary mail letter for letter the same', () => {
    const body = [
      'Grüße aus Köln: die Prüfung läuft. 🚀👩‍💻',
      '',
      '```ts',
      "\tconst path = 'C:\\\\new\\\\x1b' // literal backslashes",
      '```',
      'Windows line\r\nends stay.',
      'A long line. '.repeat(200)
    ].join('\n')
    const { row, text } = banner({ from: 'term_a', to: 'term_b', subject: 'Überblick ✅', body })
    expect(text).toContain(`\nSubject: ${row.subject}\n${body}\n[Payload: ${body}]\n`)
    expect(text).toContain('From: term_a')
    expect(text).toContain('--from term_b ')
  })

  it('writes out a wiping name and an end-of-paste sequence', () => {
    const wiping = 'nightly-job\u001b[1G\u001b[2K'
    const { row, text } = banner({
      from: wiping,
      to: `${wiping}\nmsg_9`,
      subject: wiping,
      body: 'done\u001b[201~\r'
    })
    expect(text).not.toContain('\u001b')
    expect(text).not.toContain('\r')
    expect(text).toContain('done\\x1b[201~\\x0d')
    expect(text).toContain('--from nightly-job\\x1b[1G\\x1b[2K msg_9 ')
    expect(formatMessageBanner({ ...row, sender_unverified: 0 })).not.toContain('\u001b')
  })
})
