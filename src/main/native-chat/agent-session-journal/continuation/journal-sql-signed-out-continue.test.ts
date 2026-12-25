import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND,
  agentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../item-lifecycle/journal-payload-bounds'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../../agent-session-attachments/agent-session-attachment-claims'
import Database from '../../../sqlite/sync-database'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { applyJournalDomainDispatch } from '../dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../items/journal-domain-item'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../journal-domain-submission-admission'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from '../journal-sql-status-cuts'
import {
  readJournalSqlSignedOutContinue,
  readJournalSqlSweepCut
} from './journal-sql-signed-out-continue'
import { readJournalSqlUsageLimitChats } from '../status/journal-sql-usage-limit-lookup'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const target = { sessionId: 'chat-1', epoch: 'e' }
const facts = {
  identity: {
    ...target,
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: null
  }
}

let dir = ''
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-signed-out-continue-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const inWriter = (write: () => void) => {
  db.exec('BEGIN IMMEDIATE')
  write()
  db.exec('COMMIT')
}

function appendItem(
  itemId: string,
  body: AgentJournalItemBody,
  fence: number,
  turnItemId?: string,
  agy = false
): string {
  const identity = agy
    ? { provider: 'legacy' as const, agent: 'antigravity', sessionId: 's', recordId: itemId }
    : { provider: 'codex' as const, threadId: 't', turnId: itemId, ordinal: 0 }
  inWriter(() =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity,
        body,
        options: {
          fence,
          turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
        }
      },
      NOW
    )
  )
  return agentJournalItemKey(identity)
}

function submit(
  clientMessageId: string,
  origin: 'host' | 'client',
  fence: number,
  state: 'accepted' | 'rejected',
  at: number,
  opts: {
    usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
    reject?: ReturnType<typeof agentSessionFailureFact<'providerRejected' | 'notSignedIn'>>
  } = {}
): void {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'go' }]
  }
  inWriter(() => {
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence,
          handoverRecorded: true,
          origin,
          ...(opts.usageLimitContinuation && {
            usageLimitContinuation: opts.usageLimitContinuation
          }),
          source: { kind: 'user' }
        }
      },
      facts,
      at
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input:
          state === 'accepted'
            ? { clientMessageId, fence, state: 'accepted', providerIdentity: null }
            : {
                clientMessageId,
                fence,
                state: 'rejected',
                ...agentSessionFailureWords(opts.reject ?? agentSessionFailureFact('notSignedIn'), {
                  surface: 'rejection'
                })
              }
      },
      at
    )
  })
}

function appendFailedTurn(
  id: string,
  clientMessageId: string,
  fence: number,
  completedAt: number,
  failure: ReturnType<typeof agentSessionFailureFact>
): string {
  const turnItemId = appendItem(
    id,
    {
      kind: 'turn',
      turnId: id,
      userItemId: agentJournalSubmissionKey(clientMessageId),
      state: 'completed',
      outcome: 'failure',
      startedAt: completedAt - 400,
      completedAt
    },
    fence
  )
  appendItem(
    `status-${id}`,
    { kind: 'status', ...agentSessionFailureWords(failure, { surface: 'row' }), tone: 'error' },
    fence,
    turnItemId
  )
  return turnItemId
}

const readCuts = () => {
  const ctx = new JournalSqlStatusContext(new JournalSqlScope(db, target.sessionId, target.epoch))
  return {
    usageLimitCut: readJournalSqlUsageLimitCut(ctx),
    signedOutContinue: readJournalSqlSignedOutContinue(ctx)
  }
}

it('sees through signed-out host continues (failed turn, multi-hop, and refused submission) without leaking into usageLimitCut', () => {
  const resetsAt = NOW + 2 * HOUR
  submit('user-1', 'client', 1, 'accepted', NOW - 10_000)
  const turnItemId = appendFailedTurn(
    'turn-1',
    'user-1',
    1,
    NOW - 5_000,
    agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  )
  const tag = usageLimitContinueTag({ turnItemId, resetsAt })
  expect(readCuts().usageLimitCut).toMatchObject({ turnItemId, resetsAt, chain: 0, fence: 1 })
  expect(readCuts().signedOutContinue).toBeNull()

  const continue1 = usageLimitContinueMessageId(NOW, tag, '0000000000000001')
  submit(continue1, 'host', 2, 'accepted', NOW)
  appendFailedTurn('turn-2', continue1, 2, NOW + 500, agentSessionFailureFact('notSignedIn'))
  expect(readCuts()).toEqual({
    usageLimitCut: null,
    signedOutContinue: {
      turnItemId,
      resetsAt,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 5_000,
      signedOut: { at: NOW + 500, fence: 2 }
    }
  })

  const continue2 = usageLimitContinueMessageId(NOW + 2_000, tag, '0000000000000002')
  submit(continue2, 'host', 3, 'rejected', NOW + 2_000)
  expect(readCuts()).toEqual({
    usageLimitCut: null,
    signedOutContinue: {
      turnItemId,
      resetsAt,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 5_000,
      signedOut: { at: NOW + 2_000, fence: 3 }
    }
  })

  submit('user-after', 'client', 3, 'accepted', NOW + 4_000)
  appendFailedTurn(
    'turn-user',
    'user-after',
    3,
    NOW + 4_500,
    agentSessionFailureFact('notSignedIn')
  )
  expect(readCuts()).toEqual({ usageLimitCut: null, signedOutContinue: null })
})

it('does not repeat request-boundary SQLite queries for healthy completed chats', () => {
  submit('healthy-1', 'client', 1, 'accepted', NOW)
  appendItem(
    'turn-healthy-1',
    {
      kind: 'turn',
      turnId: 'turn-healthy-1',
      userItemId: agentJournalSubmissionKey('healthy-1'),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW,
      completedAt: NOW + 500
    },
    1
  )
  const countRows = (read: (ctx: JournalSqlStatusContext) => unknown) => {
    const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
    read(new JournalSqlStatusContext(scope))
    return scope.work.rows
  }
  const baseRows = countRows(readJournalSqlUsageLimitCut)
  expect(countRows(readJournalSqlSweepCut)).toBe(baseRows)
})

it('sees through a no-work wake turn between the cut and a signed-out host continue', () => {
  const resetsAt = NOW + 2 * HOUR
  submit('user-1', 'client', 1, 'accepted', NOW - 10_000)
  const turnItemId = appendFailedTurn(
    'turn-1',
    'user-1',
    1,
    NOW - 5_000,
    agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  )
  const wakeItemId = agentJournalItemKey({
    provider: 'codex',
    threadId: 't',
    turnId: 'wake',
    ordinal: 0
  })
  appendItem(
    'wake',
    {
      kind: 'turn',
      turnId: 'wake',
      userItemId: wakeItemId,
      state: 'completed',
      outcome: 'success',
      startedAt: NOW - 3_000,
      completedAt: NOW - 2_990
    },
    1
  )
  appendItem(
    'wake-notice',
    { kind: 'message', role: 'system', blocks: [{ type: 'text', text: 'task finished' }] },
    1,
    wakeItemId
  )
  expect(readCuts().usageLimitCut).toMatchObject({ turnItemId, resetsAt })

  const tag = usageLimitContinueTag({ turnItemId, resetsAt })
  const continue1 = usageLimitContinueMessageId(NOW, tag, '0000000000000001')
  submit(continue1, 'host', 2, 'rejected', NOW)
  expect(readCuts()).toEqual({
    usageLimitCut: null,
    signedOutContinue: {
      turnItemId,
      resetsAt,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 5_000,
      signedOut: { at: NOW, fence: 2 }
    }
  })
})

it('resolves Antigravity prediction denials, O(1) switched quota/denial chains past 5 hops, cold index discovery, and leaves ordinary retries/other providers unchanged', () => {
  const agySubmit = (
    id: string,
    fence: number,
    at: number,
    opts: NonNullable<Parameters<typeof submit>[5]> & { origin?: 'client' | 'host' } = {}
  ) => submit(id, opts.origin ?? 'host', fence, opts.reject ? 'rejected' : 'accepted', at, opts)
  const agyFailedTurn = (
    id: string,
    clientMessageId: string,
    fence: number,
    completedAt: number,
    kind: 'denial' | 'quota',
    resetsAt?: number
  ) => {
    const turnItemId = appendItem(
      id,
      {
        kind: 'turn',
        turnId: id,
        userItemId: agentJournalSubmissionKey(clientMessageId),
        state: 'completed',
        outcome: 'failure',
        startedAt: completedAt - 100,
        completedAt
      },
      fence,
      undefined,
      true
    )
    const statusBody: AgentJournalItemBody =
      kind === 'denial'
        ? {
            kind: 'status',
            text: 'Permission denied on aiplatform.endpoints.predict',
            tone: 'error',
            providerFrame: {
              provider: 'antigravity',
              kind: ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND,
              payload: boundPayload(
                '403 PERMISSION_DENIED aiplatform.endpoints.predict',
                PROVIDER_FRAME_PAYLOAD_LIMITS
              )
            }
          }
        : {
            kind: 'status',
            ...agentSessionFailureWords(
              agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
              { surface: 'row' }
            ),
            tone: 'error'
          }
    appendItem(`st-${id}`, statusBody, fence, turnItemId, true)
    return turnItemId
  }
  const sweepCut = (requested?: string) =>
    readJournalSqlSweepCut(
      new JournalSqlStatusContext(new JournalSqlScope(db, target.sessionId, target.epoch)),
      requested
    )

  // 1. Direct Antigravity prediction denial -> switchOnly root + partial index cold discovery, usageLimitCut stays null.
  agySubmit('u1', 1, NOW - 10_000, { origin: 'client' })
  const rootId = agyFailedTurn('t1', 'u1', 1, NOW - 9_000, 'denial')
  expect(readCuts().usageLimitCut).toBeNull()
  expect(sweepCut()).toEqual({
    turnItemId: rootId,
    chain: 0,
    switchOnly: true,
    fence: 1,
    turnEndedAt: NOW - 9_000
  })
  expect(readJournalSqlUsageLimitChats(db, ['chat-1'])).toEqual(['chat-1'])

  // 2. Walk past 6 hops (denial -> quota -> denial -> ... -> attributed pre-open providerRejected) resolves root in O(1).
  for (let hop = 1; hop <= 6; hop++) {
    const switchAt = NOW + hop * 1_000
    const tag = usageLimitContinueTag({ turnItemId: rootId, resetsAt: switchAt })
    const msgId = usageLimitContinueMessageId(switchAt, tag, String(hop).padStart(16, '0'))
    agySubmit(msgId, hop + 1, switchAt, {
      usageLimitContinuation: { turnItemId: rootId, resetsAt: switchAt, resetFromSwitch: true }
    })
    const qReset = NOW + (hop + 1) * HOUR
    const hopTurnId = agyFailedTurn(
      `t-hop-${hop}`,
      msgId,
      hop + 1,
      switchAt + 200,
      hop % 2 === 1 ? 'quota' : 'denial',
      qReset
    )
    if (hop % 2 === 1) {
      expect(sweepCut(hopTurnId)).toMatchObject({ turnItemId: hopTurnId, resetsAt: qReset })
    }
    expect(sweepCut()).toEqual({
      turnItemId: rootId,
      chain: 0,
      switchOnly: true,
      fence: 1,
      turnEndedAt: NOW - 9_000,
      signedOut: {
        at: switchAt + 200,
        fence: hop + 1,
        cause: hop % 2 === 1 ? 'quota' : 'prediction-denied',
        turnItemId: hopTurnId,
        ...(hop % 2 === 1 ? { resetsAt: qReset } : {})
      }
    })
  }
  // Pre-open providerRejected with predictionPermissionDenied resolves root, unless neverReachedAgent is true.
  const tag7 = usageLimitContinueTag({ turnItemId: rootId, resetsAt: NOW + 7_000 })
  const msg7 = usageLimitContinueMessageId(NOW + 7_000, tag7, '0000000000000007')
  agySubmit(msg7, 8, NOW + 7_000, {
    usageLimitContinuation: { turnItemId: rootId, resetsAt: NOW + 7_000, resetFromSwitch: true },
    reject: agentSessionFailureFact('providerRejected', { predictionPermissionDenied: true })
  })
  expect(sweepCut()?.signedOut).toEqual({ at: NOW + 7_000, fence: 8, cause: 'prediction-denied' })
  const tag8 = usageLimitContinueTag({ turnItemId: rootId, resetsAt: NOW + 8_000 })
  const msg8 = usageLimitContinueMessageId(NOW + 8_000, tag8, '0000000000000008')
  agySubmit(msg8, 9, NOW + 8_000, {
    usageLimitContinuation: { turnItemId: rootId, resetsAt: NOW + 8_000, resetFromSwitch: true },
    reject: agentSessionFailureFact('providerRejected', {
      predictionPermissionDenied: true,
      neverReachedAgent: true
    })
  })
  expect(sweepCut()).toBeNull()

  // 3. Ordinary timed retry (no resetFromSwitch) hitting quota keeps chain=1 instead of resolving as onward switch.
  agySubmit('u2', 10, NOW + 20_000, { origin: 'client' })
  const qRoot = agyFailedTurn('t-q1', 'u2', 10, NOW + 21_000, 'quota', NOW + HOUR)
  const qTag = usageLimitContinueTag({ turnItemId: qRoot, resetsAt: NOW + HOUR })
  const timedRetry = usageLimitContinueMessageId(NOW + HOUR, qTag, '0000000000000009')
  agySubmit(timedRetry, 10, NOW + HOUR)
  const qSecond = agyFailedTurn('t-q2', timedRetry, 10, NOW + HOUR + 200, 'quota', NOW + 2 * HOUR)
  expect(sweepCut()).toMatchObject({ turnItemId: qSecond, chain: 1, resetsAt: NOW + 2 * HOUR })

  // 4. Dropped partial index uses the indexed provider prefix for cold candidate discovery on a fresh DB handle.
  db.exec('DROP INDEX journal_items_prediction_denied_status')
  const coldDb = new Database(join(dir, 'journal.db'))
  try {
    expect(readJournalSqlUsageLimitChats(coldDb, ['chat-1'])).toEqual(['chat-1'])
  } finally {
    coldDb.close()
  }
})
