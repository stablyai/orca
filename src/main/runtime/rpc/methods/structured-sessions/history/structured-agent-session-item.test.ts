import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalToolCallItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { runJournalTransaction } from '../../../../../native-chat/agent-session-journal/database/journal-database'
import { migrateJournalDomainSchema } from '../../../../../native-chat/agent-session-journal/database/journal-domain-migrations'
import { readJournalDomainEntity } from '../../../../../native-chat/agent-session-journal/chat-reads/journal-domain-entity-read'
import { applyJournalDomainItem } from '../../../../../native-chat/agent-session-journal/items/journal-domain-item'
import { journalDomainTimelineReads } from '../../../../../native-chat/agent-session-journal/chat-reads/journal-domain-timeline-reads'
import { applyJournalDomainLifecycle } from '../../../../../native-chat/agent-session-journal/item-lifecycle/journal-domain-lifecycle'
import { resolveJournalGuardedItem } from '../../../../../native-chat/agent-session-journal/writing/journal-timeline-resolution'
import { runJournalSqlSteps } from '../../../../../native-chat/agent-session-journal/writing/journal-sql-steps'
import type { JournalWriterStep } from '../../../../../native-chat/agent-session-journal/writing/journal-writer-step'
import { decideItem } from '../../../../../native-chat/agent-session-timeline/provider-timeline-item-decisions'
import {
  ProviderTimelineRows,
  providerKey
} from '../../../../../native-chat/agent-session-timeline/provider-timeline-rows'
import { createLegacyProviderTimelineIdentityScheme } from '../../../../../native-chat/agent-session-timeline/provider-timeline-identity'
import { ProviderTimelineState } from '../../../../../native-chat/agent-session-timeline/provider-timeline-state'
import { structuredAgentSessionJournalAppendOptions } from '../../../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-append-options'
import type { StructuredAgentSessionEventSink } from '../../../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { writeClaudeUnseenToolResult } from '../../../../../claude/structured/journal/claude-unseen-tool-result'
import { AgentJournalItemBodySchema } from '#shared/agent-session/journal/agent-session-journal-schemas'
import { structuredAgentSessionToolCallBlock } from '#shared/agent-session/view/messages/structured-agent-session-tool-call-block'
import { JournalSqlScope } from '../../../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import Database from '../../../../../sqlite/sync-database'
import { LOCAL_CLI_RPC_CALLER, type RpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { STRUCTURED_AGENT_SESSION_ITEM_METHODS } from './structured-agent-session-item'

const target = { sessionId: SESSION, epoch: 'epoch-1' }
const identity = (turnId: string) => ({
  provider: 'codex' as const,
  threadId: 't-1',
  turnId,
  ordinal: 0
})
let db: Database.Database

function launchedOn(accountId: string, fence: number): void {
  db.prepare(
    `INSERT INTO agent_session_records(session_id, record_json) VALUES(?, ?)
     ON CONFLICT(session_id) DO UPDATE SET record_json = excluded.record_json`
  ).run(
    SESSION,
    JSON.stringify({
      launchedAccount: {
        fence,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: `/seeded/${accountId}` },
        accountId,
        route: 'managed'
      }
    })
  )
}

/** A turn at `fence` that ended signed out; answers the failure line's item id. */
function signedOutTurn(turnId: string, fence: number): string {
  const line = identity(`${turnId}-failure`)
  const write = (key: ReturnType<typeof identity>, body: AgentJournalItemBody, turn?: string) =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: key,
        body,
        options: {
          fence,
          turnScope: turn ? { kind: 'turn', turnItemId: turn } : { kind: 'thread' },
          observedAt: 1
        }
      },
      1
    )
  runJournalTransaction(db, () => {
    write(identity(turnId), { kind: 'turn', turnId, state: 'completed', outcome: 'failure' })
    write(
      line,
      {
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(
          agentSessionFailureFact('notSignedIn', { account: 'managed' }),
          {
            surface: 'row'
          }
        )
      },
      agentJournalItemKey(identity(turnId))
    )
  })
  return agentJournalItemKey(line)
}

beforeEach(() => {
  db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('ws-1', ?, ?, 0, 1)`
  ).run(target.sessionId, target.epoch)
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  setStructuredAgentSessionHost(
    Object.assign(hostStub(), {
      reads: { sessionAgent: () => 'claude' },
      historyItem: async (_session: string, itemId: string) => {
        const read = readJournalDomainEntity(scope, { kind: 'item-detail', itemId })
        return read.kind === 'item-detail' ? read.item : null
      },
      journalReads: async () => ({
        itemLaunchAccount: async (itemId: string) => {
          const read = readJournalDomainEntity(scope, { kind: 'item-launch-account', itemId })
          return read.kind === 'item-launch-account' ? read.account : undefined
        }
      })
    })
  )
})
afterEach(() => {
  clearStructuredHostStub()
  db.close()
})

async function read(itemId: string, caller: RpcCallerIdentity | undefined) {
  const client = { ...STRUCTURED_CLIENT, ...(caller ? { caller } : {}) }
  const reply = await call('agentSession.item', { sessionId: SESSION, itemId }, client, {}, [
    ...STRUCTURED_AGENT_SESSION_ITEM_METHODS
  ])
  expect(reply).toMatchObject({ ok: true, result: { item: { itemId } } })
  return reply
}

it("never sends the account id past this computer's own window", async () => {
  launchedOn('acct-a', 1)
  const line = signedOutTurn('turn-1', 1)
  for (const caller of [
    undefined,
    LOCAL_CLI_RPC_CALLER,
    { kind: 'paired-device', deviceId: 'device-1' } as const
  ]) {
    expect(JSON.stringify(await read(line, caller))).not.toContain('acct-a')
  }
})

function storedToolBody(itemId: string): AgentJournalToolCallItem {
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const read = readJournalDomainEntity(scope, { kind: 'item-detail', itemId })
  if (read.kind !== 'item-detail' || !read.item || read.item.body.kind !== 'tool-call') {
    throw new Error(`expected stored tool call for ${itemId}`)
  }
  return read.item.body
}

it('stamps tool start once and live end once, preferring provider duration on wire and blocks', async () => {
  const id = identity('tool-turn')
  const itemId = agentJournalItemKey(id)
  const put = (body: AgentJournalToolCallItem, at: number, recovered?: true) =>
    runJournalTransaction(db, () =>
      applyJournalDomainItem(
        db,
        target,
        {
          kind: 'item',
          identity: id,
          body,
          options: { fence: 1, turnScope: { kind: 'thread' }, ...(recovered ? { recovered } : {}) }
        },
        at
      )
    )
  const shell = (state: AgentJournalToolCallItem['state']): AgentJournalToolCallItem => ({
    kind: 'tool-call',
    name: 'shell',
    input: { command: 'cargo test' },
    state
  })

  put(shell('running'), 1_000)
  expect(storedToolBody(itemId)).toMatchObject({ startedAt: 1_000 })
  expect(storedToolBody(itemId).completedAt).toBeUndefined()
  put(shell('running'), 2_500)
  expect(storedToolBody(itemId)).toMatchObject({ startedAt: 1_000 })
  expect(storedToolBody(itemId).completedAt).toBeUndefined()
  put(shell('completed'), 4_000)

  const done = storedToolBody(itemId)
  expect(done).toMatchObject({ startedAt: 1_000, completedAt: 4_000 })
  expect(AgentJournalItemBodySchema.parse(done)).toMatchObject({
    startedAt: 1_000,
    completedAt: 4_000
  })
  expect(structuredAgentSessionToolCallBlock(done, itemId)).toMatchObject({
    startedAt: 1_000,
    completedAt: 4_000,
    durationMs: 3_000
  })
  expect(await read(itemId, undefined)).toMatchObject({
    ok: true,
    result: { item: { body: { startedAt: 1_000, completedAt: 4_000 } } }
  })

  put({ ...shell('completed'), durationMs: 50 }, 5_000)
  const providerMeasured = storedToolBody(itemId)
  expect(providerMeasured).toMatchObject({ startedAt: 1_000, completedAt: 4_000, durationMs: 50 })
  expect(structuredAgentSessionToolCallBlock(providerMeasured, itemId).durationMs).toBe(50)

  const legacyId = agentJournalItemKey(identity('tool-terminal-only'))
  runJournalTransaction(db, () =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: identity('tool-terminal-only'),
        body: shell('completed'),
        options: { fence: 1, turnScope: { kind: 'thread' } }
      },
      6_000
    )
  )
  const terminalOnly = storedToolBody(legacyId)
  expect(terminalOnly.startedAt).toBeUndefined()
  expect(terminalOnly.completedAt).toBeUndefined()
  expect(structuredAgentSessionToolCallBlock(terminalOnly, legacyId).durationMs).toBeUndefined()
  expect(AgentJournalItemBodySchema.safeParse(terminalOnly).success).toBe(true)

  const recoveredId = agentJournalItemKey(identity('tool-recovered'))
  runJournalTransaction(db, () =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: identity('tool-recovered'),
        body: shell('running'),
        options: { fence: 1, turnScope: { kind: 'thread' }, recovered: true }
      },
      7_000
    )
  )
  expect(storedToolBody(recoveredId).startedAt).toBeUndefined()
})

it('keeps lifecycle guards and batches blind to host stamps and leaves history batches unstamped', () => {
  const id = identity('lifecycle-tool')
  const itemId = agentJournalItemKey(id)
  const timelineView = journalDomainTimelineReads(db, target, undefined, 1)
  const batch = (body: AgentJournalToolCallItem, at: number, liveToolTiming?: boolean) =>
    runJournalTransaction(db, () =>
      applyJournalDomainLifecycle(
        db,
        target,
        {
          settlementId: `tool-${at}`,
          fence: 1,
          mutations: [{ kind: 'item', identity: id, body, turnScope: { kind: 'thread' } }],
          ...(liveToolTiming === undefined ? {} : { liveToolTiming })
        },
        at
      )
    )
  const running = (extra: Partial<AgentJournalToolCallItem> = {}): AgentJournalToolCallItem => ({
    kind: 'tool-call',
    name: 'shell',
    input: { command: 'cargo build' },
    state: 'running',
    ...extra
  })

  batch(running(), 2_000)
  expect(storedToolBody(itemId).startedAt).toBe(2_000)
  const resolved = resolveJournalGuardedItem(
    timelineView,
    { kind: 'guarded-item', identity: id, body: running(), change: 'update' },
    { kind: 'thread' }
  )
  expect(resolved).toMatchObject({ kind: 'resolved', item: { body: { startedAt: 2_000 } } })

  batch({ ...running(), state: 'completed' }, 5_000)
  expect(storedToolBody(itemId)).toMatchObject({ startedAt: 2_000, completedAt: 5_000 })
  const settledRepeat = resolveJournalGuardedItem(
    timelineView,
    {
      kind: 'guarded-item',
      identity: id,
      body: { ...running(), state: 'completed' },
      change: 'update'
    },
    { kind: 'thread' }
  )
  expect(settledRepeat).toEqual({
    kind: 'resolved',
    item: { identity: id, body: storedToolBody(itemId) }
  })
  expect(
    resolveJournalGuardedItem(
      timelineView,
      {
        kind: 'guarded-item',
        identity: id,
        body: { ...running(), state: 'completed', input: { command: 'other' } },
        change: 'update'
      },
      { kind: 'thread' }
    )
  ).toEqual({ kind: 'dropped', reason: 'item-settled' })

  const historyId = identity('history-tool')
  const historyKey = agentJournalItemKey(historyId)
  runJournalTransaction(db, () =>
    applyJournalDomainLifecycle(
      db,
      target,
      {
        settlementId: 'history-open',
        fence: 1,
        liveToolTiming: false,
        mutations: [
          { kind: 'item', identity: historyId, body: running(), turnScope: { kind: 'thread' } }
        ]
      },
      6_000
    )
  )
  expect(storedToolBody(historyKey).startedAt).toBeUndefined()
})

it('commits guarded tool updates and unseen results with restored timing within admission reservations', () => {
  const runSteps = (steps: JournalWriterStep[], savedAt: number) =>
    runJournalTransaction(
      db,
      () =>
        runJournalSqlSteps(
          db,
          { target: { ...target, ownerToken: 'owner' }, operation: { kind: 'steps', steps } },
          savedAt
        ).value
    )
  const context = {
    sessionId: SESSION,
    agent: 'claude' as const,
    generation: 'gen-1',
    rows: new ProviderTimelineRows({
      scheme: createLegacyProviderTimelineIdentityScheme({
        agent: 'claude',
        sessionId: SESSION
      }),
      generation: 'gen-1',
      namespace: 'tool-timing'
    })
  }
  const decisionInput = { context, state: new ProviderTimelineState(), serial: () => 1 }
  const openTool = (item: string) => {
    const decision = decideItem(decisionInput, {
      type: 'item.open',
      item,
      body: { kind: 'tool-call', name: 'shell', input: { command: 'cargo test' }, state: 'running' }
    })
    const write = decision.writes?.[0]
    if (!write || write.resolution.kind !== 'guarded-item') {
      throw new Error('expected guarded-item open write')
    }
    const result = runSteps(
      [
        {
          kind: 'resolved-item',
          reservedBytes: write.reservedBytes,
          resolution: write.resolution,
          options: structuredAgentSessionJournalAppendOptions(1, write.options)
        }
      ],
      1_000
    )
    expect(result.failure?.message ?? null).toBeNull()
    return {
      itemId: context.rows.item('item', providerKey(item), null).itemId,
      identity: write.resolution.identity
    }
  }

  const first = openTool('tool-running-update')
  expect(storedToolBody(first.itemId).startedAt).toBe(1_000)
  const update = decideItem(decisionInput, {
    type: 'item.update',
    item: 'tool-running-update',
    body: {
      kind: 'tool-call',
      name: 'shell',
      input: { command: 'cargo test' },
      state: 'running',
      output: { head: 'compiling crates', byteLength: 15, digest: 'digest-1', truncated: false }
    }
  })
  const updateWrite = update.writes?.[0]
  if (!updateWrite) {
    throw new Error('expected guarded-item update write')
  }
  const updated = runSteps(
    [
      {
        kind: 'resolved-item',
        reservedBytes: updateWrite.reservedBytes,
        resolution: updateWrite.resolution,
        options: structuredAgentSessionJournalAppendOptions(1, updateWrite.options)
      }
    ],
    2_500
  )
  expect(updated.failure?.message ?? null).toBeNull()
  expect(updated.outcomes[0]?.kind).toBe('committed')
  expect(storedToolBody(first.itemId)).toMatchObject({
    startedAt: 1_000,
    state: 'running',
    output: { head: 'compiling crates' }
  })
  expect(storedToolBody(first.itemId).completedAt).toBeUndefined()

  const second = openTool('tool-unseen-result')
  let revisionFailure: string | undefined
  const sink: StructuredAgentSessionEventSink = {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {},
    tryReviseResolvedItem: (reservedBytes, resolution, options) => {
      const result = runSteps(
        [
          {
            kind: 'resolved-item',
            reservedBytes,
            resolution,
            options: structuredAgentSessionJournalAppendOptions(1, options)
          }
        ],
        3_000
      )
      revisionFailure = result.failure?.message
      return { accepted: true }
    }
  }
  writeClaudeUnseenToolResult(
    sink,
    second.identity,
    {
      kind: 'tool-call',
      name: 'shell',
      input: { command: 'cargo test' },
      state: 'completed',
      exitCode: 0,
      output: {
        head: 'test result: ok. 128 passed; 0 failed; finished in 1.2s',
        byteLength: 54,
        digest: 'digest-2',
        truncated: false
      }
    },
    { turnScope: { kind: 'thread' } }
  )
  expect(revisionFailure).toBeUndefined()
  expect(storedToolBody(second.itemId)).toMatchObject({
    startedAt: 1_000,
    completedAt: 3_000,
    state: 'completed',
    exitCode: 0
  })
})
