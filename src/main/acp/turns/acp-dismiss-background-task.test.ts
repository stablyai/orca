import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import Database from '../../sqlite/sync-database'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalSqlItemCommand } from '../../native-chat/agent-session-journal/journal-sql-item-command'
import { applyJournalSqlStepCommand } from '../../native-chat/agent-session-journal/journal-sql-step-command'
import { JournalGoalAttachmentInverse } from '../../native-chat/agent-session-journal/writing/journal-goal-attachment-inverse'
import { commandReceiptScope } from '../../native-chat/agent-session-journal/writing/command-receipt-schema'
import { readCommandReceipt } from '../../native-chat/agent-session-journal/writing/command-receipt-table'
import { buildCommandReceiptTransaction } from '../../native-chat/agent-session-journal/writing/command-receipt-transaction'
import type { JournalOperationReceipt } from '../../native-chat/agent-session-journal/writing/journal-row-writer'
import type { JournalWriterStep } from '../../native-chat/agent-session-journal/writing/journal-writer-step'
import type { JournalItemAppendOptions } from '../../native-chat/agent-session-journal/journal-store-contracts'
import type { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/journal-sql-store'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { runCommandReceiptMutation } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-receipt'
import { cancelPlan } from '../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-plans'
import { STOP_COMMAND_RECEIPT } from '../../native-chat/agent-session-wire/operations/structured-agent-session-stop-acceptance'
import type { AgentSessionTurnContext } from '../../native-chat/agent-session-wire/operations/structured-agent-session-turns'
import {
  backgroundDismissedSince,
  backgroundStopRequestedSince
} from '../../native-chat/agent-session-wire/termination/background-stop-requests'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { AcpChildStops } from '../acp-dialects/acp-dialect'
import { GROK_ACP_DIALECT } from '../acp-dialects/grok-dialect'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS } from '../timeline/acp-tool-background-handoff'
import { acpChildStopCapabilities, dismissAcpBackgroundTask } from './acp-structured-child-stop'

const SESSION = 'oc-session-1'
const FENCE = 7
const HANDLE = 'acp-task:sh_1'
const OPENCODE_DIALECT = acpLaunchSpecFor('opencode2')!.dialect
const BASE_TIME = 1_800_000_000_000

const openedDbs: { root: string; db: Database }[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const { root, db } of openedDbs.splice(0)) {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

function openRealSqlJournalHarness(hostId: string, now: () => number) {
  const root = mkdtempSync(join(tmpdir(), 'orca-dismiss-sql-'))
  const db = new Database(join(root, 'journal.sqlite'))
  openedDbs.push({ root, db })
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.exec('PRAGMA foreign_keys = OFF')
  const target = { sessionId: hostId, epoch: 'ep-1', ownerToken: 'owner-1' }
  const identity = {
    sessionId: hostId,
    workspaceId: 'ws-dismiss',
    hostId: 'local',
    agent: 'opencode' as const,
    providerHandle: claudeProviderHandle(`prov-${hostId}`, null)
  }
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES(?,?,?,0,?)`
  ).run(hostId, 'ws-dismiss', 'ep-1', FENCE)
  const facts = {
    identity,
    openedThrough: { epoch: 'ep-1', sequence: 0 },
    goals: new JournalGoalAttachmentInverse(hostId).snapshot()
  }
  const inTx = <T>(run: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = run()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const readItemBody = (itemId: string): AgentJournalItemBody | null => {
    const row = db
      .prepare(
        'SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?'
      )
      .get(hostId, 'ep-1', itemId) as { payload_json: string } | undefined
    return row ? (JSON.parse(row.payload_json) as { body: AgentJournalItemBody }).body : null
  }
  const journal = {
    cursor: () => ({ epoch: 'ep-1', sequence: 0 }),
    readInOrder: async <T>(run: () => T | Promise<T>) => run(),
    reads: { itemBody: async (itemId: string) => readItemBody(itemId) },
    appendSteps: async (steps: readonly JournalWriterStep[], beforeRun?: () => boolean) => {
      const dropped = beforeRun?.() === false
      const commit = inTx(() =>
        applyJournalSqlStepCommand(
          db,
          root,
          { target, operation: { kind: 'steps', steps, dropped }, facts, savedAt: now() } as never,
          now()
        )
      )
      return commit.value
    },
    appendItem: async (
      itemIdentity: AgentJournalItemIdentity,
      body: AgentJournalItemBody,
      options: JournalItemAppendOptions,
      receipt?: JournalOperationReceipt
    ) => {
      const savedAt = now()
      const staged = receipt?.stage ? await receipt.stage({ savedAt, row: 'item' }) : undefined
      const commit = inTx(() =>
        applyJournalSqlItemCommand(
          db,
          root,
          {
            target,
            operation: { kind: 'item', identity: itemIdentity, body, options },
            facts,
            savedAt,
            ...(staged ? { effects: staged.effects } : {})
          } as never,
          savedAt
        )
      )
      staged?.settle(commit.receiptWritten ? commit.effects : undefined)
      return commit.value
    }
  } as unknown as SqlAgentSessionJournal
  return { db, journal, readItemBody }
}

function createTranslator(options?: {
  dialect?: AcpStructuredSession['spec']['dialect']
  childStops?: AcpChildStops
}) {
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect: options?.dialect ?? OPENCODE_DIALECT
  })
  const persisted: { identity: AgentJournalItemIdentity; body: AgentJournalItemBody }[] = []
  const published: AgentChildWorkEvidence[] = []
  const forgotten: string[] = []
  const lane = {
    translator,
    isActive: true,
    hasBacklog: false,
    retry: () => {},
    backgroundTaskIdentity: (taskId: string): AgentJournalItemIdentity => ({
      provider: 'legacy',
      agent: 'opencode',
      sessionId: SESSION,
      recordId: `background-task:${taskId}`
    }),
    forgetLiveChildWork: (handleId: string) => {
      forgotten.push(handleId)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests dismiss helper against minimal lane/spec fields
  const session = {
    lane,
    turns: {},
    journalClosed: null,
    fence: FENCE,
    spec: { dialect: options?.dialect ?? OPENCODE_DIALECT },
    ...(options?.childStops ? { childStops: options.childStops } : {})
  } as unknown as AcpStructuredSession & AcpStructuredChild
  const update = (body: Record<string, unknown>, at: number) =>
    translator.notification('session/update', { sessionId: SESSION, update: body }, at)
  const dismiss = (
    input: { sessionId?: string; fence?: number; taskId?: string; wrote?: boolean } = {},
    at = 500
  ) =>
    dismissAcpBackgroundTask(
      session,
      {
        sessionId: input.sessionId ?? 'host-unit',
        fence: input.fence ?? FENCE,
        taskId: input.taskId ?? HANDLE,
        persist: async (write) => {
          persisted.push({ identity: write.identity, body: write.body })
          return input.wrote ?? true
        },
        publishEvidence: (batch) => {
          published.push(...batch)
        }
      },
      () => at
    )
  return { translator, lane, session, persisted, published, forgotten, update, dismiss }
}

const bgStart = (toolCallId: string) => ({
  sessionUpdate: 'tool_call',
  toolCallId,
  title: 'shell',
  kind: 'execute',
  status: 'in_progress',
  rawInput: { command: 'sleep 120', background: true }
})
const bgUpdate = (toolCallId: string, metadata: Record<string, unknown>) => ({
  sessionUpdate: 'tool_call_update',
  toolCallId,
  status: 'completed',
  rawOutput: { metadata }
})

function launchRunningShell(
  h: ReturnType<typeof createTranslator>,
  toolCallId = 'call_bg',
  shellId = 'sh_1'
) {
  h.translator.openPrompt('msg-1', 10)
  h.update(bgStart(toolCallId), 11)
  h.update(bgUpdate(toolCallId, { status: 'running', shellID: shellId }), 12)
}

function launchOnLane(lane: AcpStructuredLane, pid?: number, toolCallId = 'call_bg') {
  lane.apply(lane.translator.openPrompt('msg-1', 10).events)
  const send = (update: Record<string, unknown>, at: number) =>
    lane.apply(lane.translator.notification('session/update', { sessionId: SESSION, update }, at))
  send(bgStart(toolCallId), 11)
  send(
    bgUpdate(toolCallId, {
      status: 'running',
      shellID: 'sh_1',
      ...(pid === undefined ? {} : { pid })
    }),
    12
  )
}

describe('dismissing an ACP background shell', () => {
  it('settles only a running shell of this fence, stamps settledAt, and ignores non-task handles', async () => {
    const h = createTranslator()
    launchRunningShell(h)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    await expect(h.dismiss({ fence: FENCE + 1 })).resolves.toEqual({ cancelled: false })
    await expect(h.dismiss({ taskId: 'subagent-1' })).resolves.toEqual({ cancelled: false })
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    await expect(h.dismiss({ taskId: HANDLE }, 500)).resolves.toEqual({ cancelled: true })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.persisted.flatMap((write) => bodyBlocks(write.body))).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable', settledAt: 500 })
    )
    expect(h.forgotten).toEqual([HANDLE])
    expect(h.published).toEqual([
      expect.objectContaining({ type: 'removed', handle: { idKind: 'task_id', id: HANDLE } })
    ])

    // Settled once: a second press neither repeats the row nor counts as dismissed work.
    await expect(h.dismiss()).resolves.toEqual({ cancelled: false })
  })

  it('settles a handed-off shell and still accepts a later provider completion', async () => {
    const h = createTranslator()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_bg',
        title: 'shell',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'sleep 120', background: true }
      },
      11
    )
    h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 20)
    h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } }
      },
      30
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual(['call_bg'])

    await expect(h.dismiss({ taskId: 'acp-task:call_bg' }, 400)).resolves.toEqual({
      cancelled: true
    })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])

    const late = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_poll',
        status: 'completed',
        rawOutput: { metadata: { status: 'completed', exit: 0, shellID: 'sh_1' } }
      },
      500
    )
    expect(late.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'call_bg', state: 'done', settledAt: 500 })
    )
  })

  it('dismisses immediately during an active hold and leaves nothing for expiry to settle', async () => {
    const h = createTranslator()
    launchRunningShell(h)
    expect(h.translator.backgroundTasks.wakePinnedIds).toEqual(['sh_1'])

    h.translator.backgroundTasks.touchWakePinned(30_000)
    await expect(h.dismiss({}, 500)).resolves.toEqual({ cancelled: true })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.translator.backgroundTasks.wakePinnedIds).toEqual([])

    h.translator.backgroundTasks.touchWakePinned(60_000)
    expect(
      h.translator.backgroundTasks.expireWakePinned(
        30_000 + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS + 1,
        SESSION
      )
    ).toEqual([])
    await expect(h.dismiss({}, 600)).resolves.toEqual({ cancelled: false })
  })

  it('lets expiry settle the hold once and makes a later dismiss a no-op', async () => {
    const h = createTranslator()
    launchRunningShell(h)
    const expiresAt = 12 + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS

    const expired = h.translator.backgroundTasks.expireWakePinned(expiresAt, SESSION)
    expect(expired.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable', settledAt: expiresAt })
    )
    await expect(h.dismiss({}, expiresAt)).resolves.toEqual({ cancelled: false })
    expect(h.persisted).toHaveLength(0)
  })

  it('still revises a dismissed direct shell receipt to a late done or blocked outcome', async () => {
    for (const [exit, state] of [
      [0, 'done'],
      [1, 'blocked']
    ] as const) {
      const h = createTranslator()
      launchRunningShell(h)
      await expect(h.dismiss({}, 500)).resolves.toEqual({ cancelled: true })

      const late = h.update(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call_poll',
          status: 'completed',
          rawOutput: { metadata: { status: 'completed', exit, shellID: 'sh_1' } }
        },
        900
      )
      expect(late.flatMap((event) => blocks(event))).toContainEqual(
        expect.objectContaining({ taskId: 'sh_1', state, settledAt: 900 })
      )
    }
  })

  it('advertises and allows dismiss only when ready and background task Stop is unavailable', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests readiness check only
    const starting = {
      lane: null,
      turns: null,
      journalClosed: null
    } as unknown as AcpStructuredChild
    expect(acpChildStopCapabilities(starting)?.supportsDismiss).toBe(false)

    // Provider with backgroundTaskStop (like Grok): disallow local dismiss bypass.
    const grok = createTranslator({
      dialect: { ...OPENCODE_DIALECT, backgroundTaskStop: GROK_ACP_DIALECT.backgroundTaskStop },
      childStops: { subagents: true, backgroundTasks: true }
    })
    launchRunningShell(grok)
    expect(acpChildStopCapabilities(grok.session)?.supportsDismiss).toBe(false)
    await expect(grok.dismiss()).resolves.toEqual({ cancelled: false })
    expect(grok.persisted).toHaveLength(0)

    // Subagent Stop alone must not block dismissing an unstoppable background command.
    const subagentOnly = createTranslator({
      dialect: OPENCODE_DIALECT,
      childStops: { subagents: true, backgroundTasks: false }
    })
    launchRunningShell(subagentOnly)
    expect(acpChildStopCapabilities(subagentOnly.session)).toMatchObject({
      supportsTaskStop: true,
      supportsDismiss: true
    })
    await expect(subagentOnly.dismiss()).resolves.toEqual({ cancelled: true })
  })
})

function createRealDismissRig(
  hostId: string,
  probeLocalPid?: (pid: number) => 'alive' | 'exited' | 'unknown'
) {
  let clock = BASE_TIME
  const now = () => (clock += 50)
  const { db, journal, readItemBody } = openRealSqlJournalHarness(hostId, now)
  const sinkRecovery = vi.fn()
  const deferred = createDeferredStructuredAgentSessionEventSink({
    sessionId: hostId,
    logger: createStructuredAgentSessionLogger(),
    onFailed: sinkRecovery
  })
  deferred.bind({ journal, fence: FENCE, publish: () => {}, onCompacted: () => {} })
  const published: AgentChildWorkEvidence[] = []
  const lane = new AcpStructuredLane({
    sink: deferred.sink as ProviderTimelineSink,
    sessionId: hostId,
    agent: 'opencode',
    agentName: 'OpenCode',
    generation: 'gen-1',
    providerSessionId: SESSION,
    dialect: OPENCODE_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: () => {},
    onFailed: sinkRecovery,
    onChildWorkEvidence: (batch) => published.push(...batch),
    ...(probeLocalPid ? { probeLocalPid } : {})
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests dismiss against real journal/sink/lane
  const session = {
    lane,
    turns: {},
    journalClosed: null,
    fence: FENCE,
    spec: { dialect: OPENCODE_DIALECT }
  } as unknown as AcpStructuredSession
  const makeReceipt = (opId: string) =>
    buildCommandReceiptTransaction(
      commandReceiptScope('user-1', undefined),
      {
        operationId: opId,
        sessionId: hostId,
        callerKey: 'user-1',
        method: 'agentSession.cancel',
        fingerprint: `fp-${opId}`,
        status: 'accepted',
        acceptedAt: BASE_TIME,
        result: { kind: 'stop' }
      },
      STOP_COMMAND_RECEIPT.binding
    )
  const dismissWithReceipt = (opId: string) =>
    dismissAcpBackgroundTask(
      session,
      {
        sessionId: hostId,
        fence: FENCE,
        taskId: HANDLE,
        persist: async (write) =>
          Boolean(
            await journal.appendItem(
              write.identity,
              write.body,
              {
                fence: FENCE,
                turnScope: write.turnScope,
                observedAt: write.observedAt,
                onlyUnsettledBackgroundTask: true
              },
              makeReceipt(opId)
            )
          ),
        publishEvidence: (batch) => published.push(...batch)
      },
      now
    )
  return {
    db,
    journal,
    readItemBody,
    sinkRecovery,
    deferred,
    published,
    lane,
    session,
    now,
    dismissWithReceipt
  }
}

describe('direct host journal dismissal invariants', () => {
  it('isolates transient storage failure from the real event sink, preserves state/pid/live map, and atomically commits receipt on retry', async () => {
    const hostId = 'host-dismiss-real-1'
    let pidAlive = true
    const { db, journal, readItemBody, sinkRecovery, deferred, published, lane, session, now } =
      createRealDismissRig(hostId, () => (pidAlive ? 'alive' : 'exited'))
    const store = {
      readCommandReceipt: async (scope: ReturnType<typeof commandReceiptScope>, opId: string) =>
        readCommandReceipt(db, scope, opId),
      operationOutcomeReceipt: () => ({ stage: async () => ({ effects: [], settle: () => {} }) })
    } as never

    launchOnLane(lane, 9001)
    expect((await deferred.drained()).ok).toBe(true)
    published.length = 0

    const plan = cancelPlan({
      envelope: {
        sessionId: hostId,
        clientOperationId: 'op-dismiss-1',
        expectedRuntimeFence: null,
        payloadFingerprint: 'fp-1'
      },
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId: HANDLE,
      dismiss: true,
      acknowledgeStops: (batch) => published.push(...batch),
      flushEventSink: async () => {
        if (deferred.state().failed) {
          throw new Error('sink failed')
        }
        const res = await deferred.drained()
        if (!res.ok) {
          throw res.error
        }
      }
    })

    const originalAppend = journal.appendItem.bind(journal)
    let failOnce = true
    vi.spyOn(journal, 'appendItem').mockImplementation(async (...args) => {
      if (failOnce) {
        failOnce = false
        throw new Error('SQLITE_BUSY: transient write fault')
      }
      return originalAppend(...args)
    })

    const runOnce = () =>
      runCommandReceiptMutation({
        store,
        operationCallerKey: 'user-1',
        fingerprint: 'fp-1',
        envelope: {
          sessionId: hostId,
          clientOperationId: 'op-dismiss-1',
          expectedRuntimeFence: null,
          payloadFingerprint: 'fp-1'
        },
        plan,
        commandReceipt: STOP_COMMAND_RECEIPT,
        context: {
          sessionId: hostId,
          journal,
          fence: FENCE,
          adapter: {
            backgroundTaskStops: () => acpChildStopCapabilities(session),
            dismissBackgroundTask: (input) => dismissAcpBackgroundTask(session, input, now)
          },
          logger: createStructuredAgentSessionLogger(),
          publish: () => {},
          now
        } as unknown as AgentSessionTurnContext
      })

    // First attempt fails transiently: sink stays healthy, provider is NOT shut down, state & pid stay intact.
    const first = await runOnce()
    expect('ok' in first && !first.ok && first.refusal.code).toBe('agent_session_operation_unknown')
    expect(deferred.state().failed).toBe(false)
    expect(sinkRecovery).not.toHaveBeenCalled()
    expect(lane.translator.backgroundTasks.runningIds).toEqual(['sh_1'])
    expect(lane.translator.backgroundTasks.wakePinnedIds).toEqual(['sh_1'])
    pidAlive = false
    expect(lane.translator.backgroundTasks.wakePinnedExited()).toEqual(['sh_1'])
    pidAlive = true
    lane.restateChildStops()
    expect(published).toContainEqual(
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({ handle: { idKind: 'task_id', id: HANDLE } })
      })
    )
    published.length = 0
    expect(backgroundDismissedSince(hostId, 0)).toBe(false)
    expect(
      readCommandReceipt(db, commandReceiptScope('user-1', undefined), 'op-dismiss-1')
    ).toEqual({ verdict: 'absent' })

    // Retry with the same clientOperationId succeeds on the same live session.
    const second = await runOnce()
    expect(second).toEqual({ ok: true, value: { turnId: 'background-tasks', cancelled: true } })
    expect(deferred.state().failed).toBe(false)
    expect(sinkRecovery).not.toHaveBeenCalled()
    expect(lane.translator.backgroundTasks.runningIds).toEqual([])
    expect(backgroundDismissedSince(hostId, BASE_TIME)).toBe(true)
    expect(backgroundStopRequestedSince(hostId, 0)).toBe(false)
    expect(published).toEqual([
      expect.objectContaining({ type: 'removed', handle: { idKind: 'task_id', id: HANDLE } })
    ])

    // restateChildStops must NOT resurrect the dismissed handle.
    published.length = 0
    lane.restateChildStops()
    expect(published).toEqual([])

    // Journal row was updated in place under the assembler's exact identity.
    const itemId = agentJournalItemKey(lane.backgroundTaskIdentity('sh_1'))
    const storedBody = readItemBody(itemId)
    expect(storedBody ? bodyBlocks(storedBody) : []).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable' })
    )

    // Receipt committed atomically and replays cancelled: true even after task left running.
    const receiptRead = readCommandReceipt(
      db,
      commandReceiptScope('user-1', undefined),
      'op-dismiss-1'
    )
    expect(receiptRead.verdict).toBe('readable')
    if (receiptRead.verdict === 'readable' && receiptRead.receipt.status === 'accepted') {
      expect(receiptRead.receipt.result).toMatchObject({ kind: 'journal-row' })
      expect(
        plan.replay(
          {} as never,
          { status: 'succeeded', sessionId: hostId },
          receiptRead.receipt.result
        )
      ).toEqual({ turnId: 'background-tasks', cancelled: true })
    }
  })

  it('does not overwrite an already-settled journal row or write a receipt when onlyUnsettledBackgroundTask drops the write', async () => {
    const { db, journal, readItemBody, deferred, published, lane, dismissWithReceipt } =
      createRealDismissRig('host-dismiss-settled-1')
    launchOnLane(lane)
    expect((await deferred.drained()).ok).toBe(true)

    const identity = lane.backgroundTaskIdentity('sh_1')
    const doneBlock = {
      ...bodyBlocks(readItemBody(agentJournalItemKey(identity))!)[0],
      state: 'done' as const,
      settledAt: BASE_TIME + 100
    }
    await journal.appendItem(
      identity,
      { kind: 'message', role: 'system', blocks: [doneBlock] },
      { fence: FENCE, turnScope: { kind: 'thread' } }
    )
    published.length = 0

    expect(await dismissWithReceipt('op-settled-1')).toEqual({ cancelled: false })
    expect(published).toEqual([])
    expect(bodyBlocks(readItemBody(agentJournalItemKey(identity))!)).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'done' })
    )
    expect(
      readCommandReceipt(db, commandReceiptScope('user-1', undefined), 'op-settled-1')
    ).toEqual({ verdict: 'absent' })
  })

  it('skips persist and publishes no removal when a real completion arrives during flush, and protects a reused taskId', async () => {
    const h = createTranslator()
    launchRunningShell(h)

    let releaseFlush!: () => void
    const flushBlocked = new Promise<void>((resolve) => {
      releaseFlush = resolve
    })
    const persist = vi.fn(async () => true)
    const published: AgentChildWorkEvidence[] = []

    const stale = dismissAcpBackgroundTask(
      h.session,
      {
        sessionId: 'host-race-done',
        fence: FENCE,
        taskId: HANDLE,
        flushSink: () => flushBlocked,
        persist,
        publishEvidence: (batch) => published.push(...batch)
      },
      () => 4_000
    )

    // Real completion arrives while flush is pending.
    h.update(bgUpdate('call_poll', { status: 'completed', exit: 0, shellID: 'sh_1' }), 4_050)
    releaseFlush()

    await expect(stale).resolves.toEqual({ cancelled: false })
    expect(persist).not.toHaveBeenCalled()
    expect(published).toEqual([])
    expect(h.forgotten).toEqual([])
    expect(backgroundDismissedSince('host-race-done', 0)).toBe(false)

    // Reused taskId arriving while persist is in flight must not be cleared or emit removal.
    const r = createTranslator()
    launchRunningShell(r, 'call_bg_1', 'sh_1')
    let releasePersist!: (wrote: boolean) => void
    const inFlight = new Promise<boolean>((resolve) => {
      releasePersist = resolve
    })
    const staleReused = dismissAcpBackgroundTask(
      r.session,
      {
        sessionId: 'host-race-reuse',
        fence: FENCE,
        taskId: HANDLE,
        persist: () => inFlight,
        publishEvidence: (batch) => published.push(...batch)
      },
      () => 5_000
    )

    r.translator.backgroundTasks.clear()
    r.update(bgStart('call_bg_2'), 5_010)
    r.update(bgUpdate('call_bg_2', { status: 'running', shellID: 'sh_1' }), 5_020)
    releasePersist(true)

    // SQLite already committed the row + atomic journal-row receipt: match its replay (`cancelled: true`)
    // without clearing the replacement instance, forgetting its live entry, or emitting `removed`.
    await expect(staleReused).resolves.toEqual({ cancelled: true })
    expect(r.translator.backgroundTasks.runningIds).toEqual(['sh_1'])
    expect(published).toEqual([])
    expect(r.forgotten).toEqual([])
    expect(backgroundDismissedSince('host-race-reuse', 0)).toBe(false)

    // When persist reports wrote=false (instance 1 already settled before write), return cancelled: false.
    await expect(r.dismiss({ wrote: false }, 5_100)).resolves.toEqual({ cancelled: false })
  })

  it('skips missing or tombstoned journal rows without inserting an orphan row, deleting the tombstone, or writing a receipt', async () => {
    const hostId = 'host-dismiss-missing-1'
    const { db, readItemBody, lane, dismissWithReceipt } = createRealDismissRig(hostId)
    lane.translator.backgroundTasks.restate(
      {
        type: 'background-task',
        taskId: 'sh_1',
        kind: 'command',
        label: 'sleep',
        state: 'working'
      },
      SESSION
    )
    const itemId = agentJournalItemKey(lane.backgroundTaskIdentity('sh_1'))

    // 1) Row never landed in SQLite: no orphan row, no receipt.
    await expect(dismissWithReceipt('op-missing')).resolves.toEqual({ cancelled: false })
    expect(readItemBody(itemId)).toBeNull()
    expect(readCommandReceipt(db, commandReceiptScope('user-1', undefined), 'op-missing')).toEqual({
      verdict: 'absent'
    })

    // 2) Row was tombstoned by rewind: no orphan row, tombstone preserved, no receipt.
    db.prepare(
      'INSERT INTO journal_item_tombstones(session_id,epoch,item_id,revision) VALUES(?,?,?,?)'
    ).run(hostId, 'ep-1', itemId, 3)
    await expect(dismissWithReceipt('op-tombstone')).resolves.toEqual({ cancelled: false })
    expect(readItemBody(itemId)).toBeNull()
    expect(
      db
        .prepare(
          'SELECT revision FROM journal_item_tombstones WHERE session_id=? AND epoch=? AND item_id=?'
        )
        .get(hostId, 'ep-1', itemId)
    ).toEqual({ revision: 3 })
    expect(
      readCommandReceipt(db, commandReceiptScope('user-1', undefined), 'op-tombstone')
    ).toEqual({ verdict: 'absent' })
  })

  it('refuses non-command background tasks and tolerates throwing publishEvidence after commit', async () => {
    const h = createTranslator()
    h.translator.backgroundTasks.restate(
      { type: 'background-task', taskId: 'sh_1', kind: 'agent', label: 'worker', state: 'working' },
      SESSION
    )
    await expect(h.dismiss()).resolves.toEqual({ cancelled: false })
    expect(h.persisted).toHaveLength(0)

    const h2 = createTranslator()
    launchRunningShell(h2)
    await expect(
      dismissAcpBackgroundTask(
        h2.session,
        {
          sessionId: 'host-publish-throws',
          fence: FENCE,
          taskId: HANDLE,
          persist: async () => true,
          publishEvidence: () => {
            throw new Error('subscriber boom')
          }
        },
        () => 7_000
      )
    ).resolves.toEqual({ cancelled: true })
    expect(h2.translator.backgroundTasks.runningIds).toEqual([])
  })

  it('returns unconfirmed when the lane is backlogged, disposed, or flushSink rejects', async () => {
    const h = createTranslator()
    launchRunningShell(h)

    h.lane.hasBacklog = true
    await expect(h.dismiss()).resolves.toEqual({ cancelled: false, unconfirmed: true })
    expect(h.persisted).toHaveLength(0)

    h.lane.hasBacklog = false
    await expect(
      dismissAcpBackgroundTask(
        h.session,
        {
          sessionId: 'host-flush-fail',
          fence: FENCE,
          taskId: HANDLE,
          flushSink: async () => {
            throw new Error('sink failed')
          },
          persist: async () => true
        },
        () => 6_000
      )
    ).resolves.toEqual({ cancelled: false, unconfirmed: true })
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    h.lane.isActive = false
    await expect(h.dismiss()).resolves.toEqual({ cancelled: false, unconfirmed: true })
  })
})

function blocks(event: ProviderTimelineEvent) {
  return event.type === 'item.update' && 'body' in event ? bodyBlocks(event.body) : []
}

function bodyBlocks(body: AgentJournalItemBody) {
  return body.kind === 'message' ? body.blocks.filter(isBackgroundTaskBlock) : []
}
