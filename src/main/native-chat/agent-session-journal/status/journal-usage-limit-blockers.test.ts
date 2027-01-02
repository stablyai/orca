import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { expect, it } from 'vitest'
import { ClaudeUsageLimits } from '../../../claude/structured/journal/claude-usage-limits'
import { runJournalTransaction } from '../database/journal-database'
import Database from '../../../sqlite/sync-database'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from '../journal-sql-status-cuts'
import { readJournalDomainItems } from '../history/journal-sql-item-reads'
import {
  latestNativeChatUsageLimitCut,
  latestUnresolvedNativeChatUsageLimitCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  providerDiagnostic,
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  accountHoldReadiness,
  accountHoldVerdict
} from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-account-verdict'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { queueUsageLimitApplies } from '../../../../renderer/src/components/native-chat/queue/structured-agent-session-queue-request'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'

const at = 1_799_000_000_000
const reset = at + 60_000

function roundTrip(
  failure: AgentSessionFailureFact,
  expected: object | undefined,
  order: ('limit' | AgentJournalSubmission)[] = ['limit']
) {
  const db = new Database(':memory:')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  try {
    migrateJournalDomainSchema(db)
    const limit: [AgentJournalItemBody, AgentJournalItemBody] = [
      { kind: 'turn', turnId: 't', state: 'completed', outcome: 'failure', completedAt: at },
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(failure, {
          provider: 'claude',
          agentName: 'Claude',
          surface: 'row'
        })
      }
    ]
    const rows: { itemId: string; body: AgentJournalItemBody }[] = []
    const submissions: AgentJournalSubmission[] = []
    for (const entry of order) {
      if (entry === 'limit') {
        rows.push({ itemId: 'turn', body: limit[0] }, { itemId: 'notice', body: limit[1] })
      } else {
        submissions.push(entry)
        rows.push({
          itemId: agentJournalSubmissionKey(entry.clientMessageId),
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: entry.clientMessageId }]
          }
        })
      }
    }
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',?,1)`).run(rows.length)
    runJournalTransaction(db, () =>
      rows.forEach(({ itemId, body }, index) => {
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            sequence: index + 1,
            revision: 1,
            observedAt: at,
            turnScope:
              body.kind === 'status' ? { kind: 'turn', turnItemId: 'turn' } : { kind: 'thread' },
            body
          },
          hidden: false,
          ownerFence: 1
        })
      })
    )
    const full = readJournalDomainItems(db, target, {
      kind: 'items-by-kind',
      kinds: ['turn', 'status', 'message'],
      afterOrdinal: -1,
      limit: rows.length
    })
    expect(full.kind).toBe('items-by-kind')
    if (full.kind !== 'items-by-kind') {
      return
    }
    const strict = latestNativeChatUsageLimitCut(full.items, submissions)
    const unresolved = latestUnresolvedNativeChatUsageLimitCut(full.items, submissions)
    if (expected) {
      const cut = { turnItemId: 'turn', turnEndedAt: at, ...expected }
      expect(strict).toEqual(cut)
      expect(unresolved).toEqual(cut)
      const state = new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
      expect(readJournalSqlUsageLimitCut(state)).toEqual({ ...cut, chain: 0, fence: 1 })
    }
    return queueUsageLimitApplies(strict, unresolved, full.items, submissions, undefined, 'claude')
  } finally {
    db.close()
  }
}

it('round-trips Claude scoped and shared rejections independently of arrival order', () => {
  const fable = { provider: 'claude', scope: 'fableWeekly', resetsAt: reset }
  const session = { provider: 'claude', scope: '5h', resetsAt: reset }
  const weekly = { provider: 'claude', scope: '7d' }
  const ordinary = { provider: 'claude', scope: 'ordinaryWeekly', resetsAt: reset }
  const cases = [
    {
      types: ['seven_day_overage_included'],
      expected: { blockers: [fable], window: 'weeklyModel', resetsAt: reset }
    },
    ...['opus', 'sonnet'].map((model) => ({
      types: [`seven_day_${model}`],
      expected: { blockers: [{ ...ordinary, model }], window: 'weeklyModel', resetsAt: reset }
    })),
    // Both out at once are one blocker that names neither.
    {
      types: ['seven_day_opus', 'seven_day_sonnet'],
      expected: { blockers: [ordinary], window: 'weeklyModel', resetsAt: reset }
    },
    ...[false, true].map((reverse) => ({
      types: reverse
        ? ['five_hour', 'seven_day', 'seven_day_overage_included']
        : ['seven_day_overage_included', 'seven_day', 'five_hour'],
      expected: { blockers: [session, weekly, fable] }
    }))
  ]
  for (const { types, expected } of cases) {
    const limits = new ClaudeUsageLimits()
    const attempt = {}
    for (const rateLimitType of types) {
      limits.observe(
        {
          type: 'rate_limit_event',
          rate_limit_info: {
            status: 'rejected',
            rateLimitType,
            resetsAt: rateLimitType === 'seven_day' ? undefined : reset / 1000
          }
        },
        at,
        attempt
      )
    }
    const row = limits.result({}, at, true, { cause: 'quota' }, undefined, attempt)
    roundTrip(readAgentSessionFailureFact(row?.failure)!, expected)
  }
})

it('only looks past pending switches when an unanswered send races the queue limit', () => {
  const pending: AgentJournalSubmission = {
    clientMessageId: 'same',
    fence: 1,
    payloadFingerprint: 'input',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: at,
    resolvedAt: null,
    handoverRecorded: true,
    targetSelection: { agent: 'claude' }
  }
  const switching: AgentJournalSubmission = {
    ...pending,
    clientMessageId: 'switch',
    targetSelection: { agent: 'codex' }
  }
  const unknown: AgentJournalSubmission = { ...pending, dispatchState: 'unknown', handedOverAt: at }
  const returned: AgentJournalSubmission = {
    ...pending,
    clientMessageId: 'returned',
    dispatchState: 'rejected',
    queuedMessageId: 'card'
  }
  const holds = (...order: ('limit' | AgentJournalSubmission)[]) =>
    roundTrip({ kind: 'usageLimitReached', usageLimit: { resetsAt: reset } }, undefined, order)

  expect(holds('limit')).toBe(true)
  expect(holds('limit', pending)).toBe(false)
  expect(holds('limit', { ...pending, targetSelection: undefined })).toBe(false)
  expect(holds('limit', { ...switching, handedOverAt: at })).toBe(false)
  expect(holds('limit', switching, pending)).toBe(false)
  expect(holds('limit', unknown)).toBe(false)
  expect(holds('limit', switching)).toBe(true)
  expect(holds(unknown, 'limit', switching)).toBe(true)
  expect(holds('limit', unknown, switching)).toBe(false)
  expect(holds(unknown, 'limit', returned, switching)).toBe(true)
})

it('derives usage-limit block across legacy rows, person retries, and carries codexModelLimit in refused', () => {
  const db = new Database(':memory:')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  const accountA = {
    fence: 1,
    route: 'managed' as const,
    accountId: 'a',
    accountHome: { variable: 'CODEX_HOME' as const, path: '/a' }
  }
  try {
    migrateJournalDomainSchema(db)
    let seq = 0
    const putItem = (
      itemId: string,
      body: AgentJournalItemBody,
      turnScope: { kind: 'thread' } | { kind: 'turn'; turnItemId: string },
      launchAccount?: typeof accountA
    ) =>
      writeJournalDomainCurrentItem(db, target, {
        item: { itemId, sequence: ++seq, revision: 1, observedAt: at, turnScope, body },
        hidden: false,
        ownerFence: 1,
        ...(launchAccount && { launchAccountJson: JSON.stringify(launchAccount) })
      })
    const putSub = (clientMessageId: string, origin: 'client' | 'host', ordinal: number) => {
      const submission: AgentJournalSubmission = {
        clientMessageId,
        fence: 1,
        payloadFingerprint: clientMessageId,
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null,
        submittedAt: at,
        resolvedAt: at,
        origin
      }
      const itemId = agentJournalSubmissionKey(clientMessageId)
      db.prepare(`INSERT INTO journal_submission_attempts(
        session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,payload_json
      ) VALUES('chat','epoch',?,?,0,1,?,?,?,?,'accepted',?)`).run(
        clientMessageId,
        seq + 1,
        itemId,
        ordinal,
        at,
        clientMessageId,
        JSON.stringify(submission)
      )
      putItem(
        itemId,
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: clientMessageId }] },
        { kind: 'thread' }
      )
    }
    const fail = (
      id: string,
      endedAt: number,
      userItemId?: string,
      launch?: typeof accountA,
      detail?: string
    ) => {
      putItem(
        id,
        {
          kind: 'turn',
          turnId: id,
          state: 'completed',
          outcome: 'failure',
          completedAt: endedAt,
          ...(userItemId && { userItemId })
        },
        { kind: 'thread' },
        launch
      )
      putItem(
        `${id}-s`,
        {
          kind: 'status',
          tone: 'warning',
          ...agentSessionFailureWords(
            {
              kind: 'usageLimitReached',
              usageLimit: { resetsAt: reset },
              ...(detail ? { detail: providerDiagnostic(detail, 'person') } : {})
            },
            { provider: 'codex', agentName: 'Codex', surface: 'row' }
          )
        },
        { kind: 'turn', turnItemId: id }
      )
    }
    runJournalTransaction(db, () => {
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
        VALUES('chat','workspace','epoch',0,1)`).run()
      fail('t0', at, undefined, undefined, "You've hit your usage limit for GPT-5.3-Codex-Spark.")
      putSub('person-1', 'client', 1)
      fail(
        't1',
        at + 10_000,
        agentJournalSubmissionKey('person-1'),
        accountA,
        "You've hit your usage limit for GPT-5.3-Codex-Spark."
      )
      const contId = usageLimitContinueMessageId(
        at + 20_000,
        usageLimitContinueTag({ turnItemId: 't1', resetsAt: reset }),
        '0123456789abcdef'
      )
      putSub(contId, 'host', 2)
      fail('t2', at + 25_000, agentJournalSubmissionKey(contId), accountA)
      db.prepare(
        `UPDATE journal_chat_state SET last_sequence=? WHERE session_id='chat' AND epoch='epoch'`
      ).run(seq)
    })
    const state = new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
    expect(readJournalSqlUsageLimitCut(state)).toMatchObject({
      turnItemId: 't2',
      chain: 1,
      block: { startedAt: at, earlyTries: 1 },
      refused: [{ id: 'a', turnEndedAt: at + 10_000, codexModelLimit: true }]
    })
  } finally {
    db.close()
  }
})

it('ends the block only on same-account success or elapsed reset, and returns what the bounded walk found', () => {
  // Pattern symbols: P=client quota on A, C=host Continue on A, M=host mail on A,
  // B=client quota on B, s=success on B, S=success on A, U=success on unknown account,
  // X=non-quota failure on A, K=cancelled on A.
  const evalPattern = (pattern: string) => {
    const db = new Database(':memory:')
    const target = { sessionId: 'chat', epoch: 'epoch' }
    const acct = (id: string) => ({
      fence: 1,
      route: 'managed' as const,
      accountId: id,
      accountHome: { variable: 'CODEX_HOME' as const, path: `/${id}` }
    })
    try {
      migrateJournalDomainSchema(db)
      let seq = 0
      const putItem = (
        itemId: string,
        body: AgentJournalItemBody,
        turnScope: { kind: 'thread' } | { kind: 'turn'; turnItemId: string },
        launch?: object
      ) =>
        writeJournalDomainCurrentItem(db, target, {
          item: { itemId, sequence: ++seq, revision: 1, observedAt: at, turnScope, body },
          hidden: false,
          ownerFence: 1,
          ...(launch && { launchAccountJson: JSON.stringify(launch) })
        })
      runJournalTransaction(db, () => {
        db.prepare(
          `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
          VALUES('chat','workspace','epoch',0,1)`
        ).run()
        for (let i = 0; i < pattern.length; i++) {
          const [ch, id] = [pattern[i]!, `t${i}`]
          const msgId =
            ch === 'C'
              ? usageLimitContinueMessageId(
                  at + i,
                  usageLimitContinueTag({ turnItemId: `t${i - 1}`, resetsAt: reset }),
                  '0123456789abcdef'
                )
              : `m${i}`
          const itemId = agentJournalSubmissionKey(msgId)
          const sub: AgentJournalSubmission = {
            clientMessageId: msgId,
            fence: 1,
            payloadFingerprint: msgId,
            dispatchState: 'accepted',
            providerItemId: null,
            reason: null,
            submittedAt: at,
            resolvedAt: at,
            origin: ch === 'C' || ch === 'M' ? 'host' : 'client'
          }
          db.prepare(
            `INSERT INTO journal_submission_attempts(
              session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,payload_json
            ) VALUES('chat','epoch',?,?,0,1,?,?,?,?,'accepted',?)`
          ).run(msgId, seq + 1, itemId, i + 1, at, msgId, JSON.stringify(sub))
          putItem(
            itemId,
            { kind: 'message', role: 'user', blocks: [{ type: 'text', text: msgId }] },
            { kind: 'thread' }
          )
          const launch =
            ch === 'U'
              ? { route: 'unknown', fence: 2, accountHome: { variable: 'CODEX_HOME', path: '/b' } }
              : acct(ch === 'B' || ch === 's' ? 'b' : 'a')
          const outcome =
            ch === 'S' || ch === 's' || ch === 'U'
              ? 'success'
              : ch === 'K'
                ? 'cancellation'
                : 'failure'
          putItem(
            id,
            {
              kind: 'turn',
              turnId: id,
              state: 'completed',
              outcome,
              completedAt: at + i,
              userItemId: itemId
            },
            { kind: 'thread' },
            launch
          )
          if (ch === 'P' || ch === 'C' || ch === 'M' || ch === 'B') {
            putItem(
              `${id}-s`,
              {
                kind: 'status',
                tone: 'warning',
                ...agentSessionFailureWords(
                  { kind: 'usageLimitReached', usageLimit: { resetsAt: reset } },
                  { provider: 'codex', agentName: 'Codex', surface: 'row' }
                )
              },
              { kind: 'turn', turnItemId: id }
            )
          }
        }
        db.prepare(
          `UPDATE journal_chat_state SET last_sequence=? WHERE session_id='chat' AND epoch='epoch'`
        ).run(seq)
      })
      const ctx = new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
      let inputReads = 0
      const readInput = ctx.inputForItem.bind(ctx)
      ctx.inputForItem = (id) => {
        inputReads++
        return readInput(id)
      }
      const cut = readJournalSqlUsageLimitCut(ctx)!
      const now = at + 30_000
      const scope = {
        scope: 'host',
        account: {
          key: 'a',
          refresh: () => false,
          read: () => ({
            provider: 'codex' as const,
            status: 'ok' as const,
            error: null,
            updatedAt: at + 5_000,
            session: null,
            weekly: {
              usedPercent: 30,
              resetsAt: reset,
              windowMinutes: 10_080,
              resetDescription: null
            }
          })
        }
      }
      const record = { cut: cut.turnItemId }
      const hold = accountHoldVerdict({
        cut: { ...cut, resetsAt: cut.resetsAt! },
        scope,
        hold: record,
        now,
        movedCut: false,
        awaitingRoom: false,
        relaunched: false,
        roomAt: () => undefined,
        demand: { provider: 'codex', scope: 'all' }
      })
      return {
        block: cut.block,
        inputReads,
        status: accountHoldReadiness({
          hold,
          record,
          scope,
          now,
          sweep: { retryAt: 0 },
          movedFree: false
        })
      }
    } finally {
      db.close()
    }
  }

  expect(evalPattern('P')).toEqual({ block: undefined, inputReads: 1, status: 'ready' })
  expect(evalPattern('PCPBMP').block).toEqual({ startedAt: at, earlyTries: 2 })
  expect(evalPattern('PCMXP').block).toEqual({ startedAt: at, earlyTries: 2 })
  expect(evalPattern('PCMKP').block).toEqual({ startedAt: at, earlyTries: 2 })
  expect(evalPattern('PCMsP').block).toEqual({ startedAt: at, earlyTries: 2 })
  expect(evalPattern('PCMUP')).toMatchObject({
    block: { startedAt: at, earlyTries: 2 },
    status: 'reading_spent'
  })
  expect(evalPattern('PCMSPCMSP').block).toBeUndefined()
  expect(evalPattern('P'.repeat(14)).block).toEqual({ startedAt: at, earlyTries: 0 })
  expect(evalPattern(`${'s'.repeat(15)}P`)).toMatchObject({ block: undefined, status: 'ready' })
  expect(evalPattern(`${'s'.repeat(15)}PP`)).toMatchObject({
    block: { startedAt: at + 15, earlyTries: 0 },
    status: 'ready'
  })
  expect(evalPattern(`PCM${'s'.repeat(14)}P`)).toMatchObject({ block: undefined, status: 'ready' })
  expect(evalPattern(`PCM${'B'.repeat(13)}P`)).toMatchObject({
    block: { startedAt: at + 2, earlyTries: 0 },
    status: 'ready'
  })
  expect(evalPattern(`PCM${'P'.repeat(15)}`)).toMatchObject({
    block: { startedAt: at + 3, earlyTries: 0 },
    status: 'ready'
  })
})
