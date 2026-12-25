import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import { structuredAgentSessionForkBoundary } from '../../agent-session-wire/acquisition/structured-agent-session-fork-boundary'
import { agentSessionAttachmentStoreRoot } from '../../agent-session-attachments/agent-session-attachment-references'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { journalDomainDatabasePath } from '../database/journal-host-database'
import { readJournalDomainForkBoundary } from './journal-domain-fork-reads'
import { JournalForkPreparation } from './journal-fork-preparation'
import { applyJournalForkStagePage } from './journal-fork-stage-page'
import type { Stage } from './journal-fork-stage-state'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { SqlAgentSessionJournal } from '../store/journal-sql-store'

const BASE_TIME = 1_800_000_000_000
const WORKSPACE_ID = 'workspace-1'
const roots: string[] = []
const openJournals: SqlAgentSessionJournal[] = []

afterEach(async () => {
  await Promise.allSettled(openJournals.splice(0).map((journal) => journal.close()))
  await closeTestAgentSessionRecordStores()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function createLiveRecord(store: AgentSessionRecordStore, sessionId: string, suffix: string) {
  const reserved = await store.reserveOwner({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: WORKSPACE_ID,
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: `spawn-${suffix}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: `${BASE_TIME}-${suffix.repeat(32)}`,
      fingerprint: `fp-${suffix}`
    },
    now: BASE_TIME
  })
  const fence = reserved.record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId,
    fence,
    process: {
      hostId: 'local',
      pid: 4001,
      processStartTimeMs: BASE_TIME,
      spawnToken: `spawn-${suffix}`
    },
    now: BASE_TIME
  })
  return store.proveOwner({
    sessionId,
    fence,
    link: {
      linkId: `link-${suffix}`,
      handle: claudeProviderHandle(`provider-${suffix}`, null),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: BASE_TIME
    },
    launchAccount: { kind: 'untracked' },
    now: BASE_TIME
  })
}

const textMessage = (text: string) => ({
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text }]
})

it('paginates fork headers past page 1 with clear floor and equal-sequence ties', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-fork-headers-'))
  roots.push(root)
  const store = await openTestAgentSessionRecordStore(root)
  const sessionId = 'chat-headers-src'
  const record = await createLiveRecord(store, sessionId, '1')
  const database = await openTestAgentSessionDatabase(root)
  const source = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-1', null)
    },
    now: () => BASE_TIME
  })
  openJournals.push(source)
  const epoch = source.physicalCursor().epoch
  await source.close()
  openJournals.pop()
  await closeTestAgentSessionRecordStores()

  const { db } = openJournalDomainDatabase(journalDomainDatabasePath(root))
  try {
    const insert = db.prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,hidden,context_clear,kind,message_role,payload_json,placement_json)
       VALUES(?,?,?,?,1,?,?,1,0,?,'message',?,?,?)`
    )
    const userPayload = (itemId: string, sequence: number, text: string) =>
      JSON.stringify({
        itemId,
        revision: 1,
        sequence,
        body: textMessage(text),
        observedAt: BASE_TIME
      })
    const assistantPayload = (itemId: string, sequence: number, text: string) =>
      JSON.stringify({
        itemId,
        revision: 1,
        sequence,
        body: {
          kind: 'message',
          role: 'assistant',
          state: 'completed',
          blocks: [{ type: 'text', text }]
        },
        observedAt: BASE_TIME
      })
    const placement = (itemId: string) => JSON.stringify({ itemId, observedAt: BASE_TIME })
    insert.run(
      sessionId,
      epoch,
      'before-clear',
      1,
      1,
      0,
      0,
      'user',
      userPayload('before-clear', 1, 'before'),
      placement('before-clear')
    )
    insert.run(
      sessionId,
      epoch,
      'clear-row',
      2,
      1,
      1,
      1,
      null,
      JSON.stringify({
        itemId: 'clear-row',
        revision: 1,
        sequence: 1,
        body: { kind: 'context-clear' },
        observedAt: BASE_TIME
      }),
      placement('clear-row')
    )
    const expectedIds: string[] = []
    for (let index = 0; index < 70; index++) {
      // Create equal-sequence ties spanning the 64-row header page boundary (indices 62..66).
      const sequence = index >= 62 && index <= 66 ? 65 : index + 2
      const sequenceIndex = index >= 62 && index <= 66 ? index - 62 : 0
      const isLast = index === 69
      const itemId = `orca:msg-${index}`
      expectedIds.push(itemId)
      insert.run(
        sessionId,
        epoch,
        itemId,
        index + 3,
        sequence,
        sequenceIndex,
        0,
        isLast ? 'assistant' : 'user',
        isLast
          ? assistantPayload(itemId, sequence, 'final')
          : userPayload(itemId, sequence, `msg-${index}`),
        placement(itemId)
      )
    }
    const lastId = expectedIds.at(-1)!
    const read = readJournalDomainForkBoundary(
      new JournalSqlScope(db, sessionId, epoch),
      lastId,
      undefined,
      false
    )
    const boundary = structuredAgentSessionForkBoundary(read.snapshot, record, lastId, 'portable')
    expect(boundary).not.toBeNull()
    const prep = new JournalForkPreparation(db, {
      source: {
        sessionId,
        throughItemId: lastId,
        capability: 'portable',
        retained: boundary!.retained,
        location: record.location,
        submissionsToken: null
      }
    })
    const emitted: string[] = []
    try {
      for (;;) {
        const step = prep.next()
        if (step.kind === 'page') {
          for (const item of step.items) {
            emitted.push(agentJournalItemKey(item.identity))
          }
        } else if (step.kind === 'complete') {
          expect(step.count).toBe(70)
          break
        }
      }
    } finally {
      prep.close()
    }
    expect(emitted).toEqual(expectedIds)
  } finally {
    db.close()
  }
})

it('applyJournalForkStagePage omits empty auxiliary and clears completed auxiliary at slice budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-fork-stage-'))
  roots.push(root)
  const { db } = openJournalDomainDatabase(join(root, 'journal.db'))
  try {
    const baseStage: Stage = {
      token: 'tok-1',
      epoch: 'epoch-2',
      priorSequence: 0,
      priorRecord: null,
      count: 0,
      lastItemId: null,
      derived: null,
      lastActivity: 0,
      fence: 1,
      operationId: `${BASE_TIME}-${'2'.repeat(32)}`,
      fingerprint: 'fp-stage',
      target: { sessionId: 'child-1', epoch: 'epoch-1', ownerToken: 'owner-1' },
      identity: {
        sessionId: 'child-1',
        workspaceId: WORKSPACE_ID,
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      source: {
        sessionId: 'src-1',
        throughItemId: 'orca:a',
        capability: 'portable',
        retained: 'orca:a',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: WORKSPACE_ID,
          workspaceKind: 'git-worktree'
        },
        submissionsToken: null
      }
    }
    const plain = applyJournalForkStagePage(
      db,
      root,
      baseStage,
      {
        kind: 'fork-stage-page',
        token: 'tok-1',
        ordinal: 1,
        items: [
          {
            identity: { provider: 'orca', clientMessageId: 'plain-1' },
            body: textMessage('hi'),
            ownerFence: 1
          }
        ]
      },
      BASE_TIME
    )
    expect(plain.accepted).toBe(1)
    expect(plain.auxiliary).toBe(false)
    expect(plain.next.auxiliary).toBeUndefined()

    // 62 plain items + 1 item with 1 attachment claim = 64 units (exact slice budget).
    const uploadId = '11111111-1111-1111-1111-111111111111'
    const attachmentPath = join(agentSessionAttachmentStoreRoot(root), uploadId, 'img.png')
    const items = [
      ...Array.from({ length: 62 }, (_, index) => ({
        identity: { provider: 'orca' as const, clientMessageId: `bulk-${index}` },
        body: textMessage(`msg-${index}`),
        ownerFence: 1
      })),
      {
        identity: { provider: 'orca' as const, clientMessageId: 'with-claim' },
        body: {
          kind: 'message' as const,
          role: 'user' as const,
          blocks: [{ type: 'image-ref' as const, path: attachmentPath }]
        },
        ownerFence: 1
      }
    ]
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(0)
    let boundary: ReturnType<typeof applyJournalForkStagePage>
    try {
      boundary = applyJournalForkStagePage(
        db,
        root,
        plain.next,
        { kind: 'fork-stage-page', token: 'tok-1', ordinal: 2, items },
        BASE_TIME
      )
    } finally {
      nowSpy.mockRestore()
    }
    expect(boundary.accepted).toBe(63)
    expect(boundary.auxiliary).toBe(false)
    expect(boundary.next.auxiliary).toBeUndefined()
    expect(
      db
        .prepare(
          'SELECT upload_id,session_id FROM agent_session_attachment_claims WHERE session_id=?'
        )
        .all('child-1')
    ).toEqual([{ upload_id: uploadId, session_id: 'child-1' }])
  } finally {
    db.close()
  }
})

it('SqlAgentSessionJournal persists the right physical epoch across fork install, child writes, reopen, and epoch-replace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-fork-epoch-'))
  roots.push(root)
  const store = await openTestAgentSessionRecordStore(root)
  const database = await openTestAgentSessionDatabase(root)
  const sourceId = 'chat-epoch-src'
  const sourceRecord = await createLiveRecord(store, sourceId, '3')
  const source = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: sourceId,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-3', null)
    },
    now: () => BASE_TIME
  })
  openJournals.push(source)
  const assistant = await source.appendItem(
    { provider: 'claude', sessionId: sourceId, uuid: 'reply-1' },
    {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: 'hello' }]
    },
    {
      fence: sourceRecord.lease.runtimeFence,
      ownerFence: sourceRecord.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )

  const stageInto = async (targetId: string, suffix: string) => {
    const targetRecord = await createLiveRecord(store, targetId, suffix)
    const target = await SqlAgentSessionJournal.open({
      database,
      identity: {
        sessionId: targetId,
        workspaceId: WORKSPACE_ID,
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle(`provider-${suffix}`, null)
      },
      now: () => BASE_TIME
    })
    openJournals.push(target)
    const read = await source.reads.forkBoundary(assistant.itemId, undefined, true)
    const boundary = structuredAgentSessionForkBoundary(
      read.snapshot,
      sourceRecord,
      assistant.itemId,
      'tip'
    )
    const copy = await database.prepareForkCopy({
      source: {
        sessionId: sourceId,
        throughItemId: assistant.itemId,
        capability: 'tip',
        retained: boundary!.retained,
        location: sourceRecord.location,
        submissionsToken: read.submissionsToken
      }
    })
    const installation = await target.stageFork(copy, {
      fence: targetRecord.lease.runtimeFence,
      operationId: `${BASE_TIME}-${suffix.repeat(32)}`,
      fingerprint: `fork-${suffix}`
    })
    const receipt = store.conversationReceipts.forkBoundary(targetId, {
      sessionId: sourceId,
      itemId: assistant.itemId,
      childBoundary: { kind: 'start' }
    })
    return { target, targetRecord, installation, receipt }
  }

  const plain = await stageInto('chat-epoch-plain', '4')
  const plainCommit = await plain.target.write({ kind: 'fork-install' }, () => ({
    receipt: plain.receipt,
    forkInstall: plain.installation
  }))
  const plainEpoch = plainCommit.forkInstalled!.epoch
  expect(plain.target.physicalCursor().epoch).toBe(plainEpoch)
  await plain.target.appendItem(
    { provider: 'claude', sessionId: 'chat-epoch-plain', uuid: 'after-fork-1' },
    {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: 'after-fork' }]
    },
    {
      fence: plain.targetRecord.lease.runtimeFence,
      ownerFence: plain.targetRecord.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
  await plain.target.close()
  const reopenedPlain = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: 'chat-epoch-plain',
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-4', null)
    },
    now: () => BASE_TIME
  })
  openJournals.push(reopenedPlain)
  expect(reopenedPlain.physicalCursor().epoch).toBe(plainEpoch)
  const plainHistory = await reopenedPlain.history({ direction: 'tail', limit: 10 })
  expect(plainHistory.result.ok).toBe(true)
  if (plainHistory.result.ok) {
    expect(plainHistory.result.page.items.length).toBe(2)
  }

  const firstMsg = await stageInto('chat-epoch-send', '5')
  const sendCommit = await firstMsg.target.write(
    {
      kind: 'submission',
      input: {
        clientMessageId: 'first-1',
        fence: firstMsg.targetRecord.lease.runtimeFence,
        origin: 'client',
        body: textMessage('follow-up'),
        payloadFingerprint: agentSessionSendBodyFingerprint(
          'chat-epoch-send',
          textMessage('follow-up')
        )
      }
    },
    () => ({ receipt: firstMsg.receipt, forkInstall: firstMsg.installation })
  )
  expect(firstMsg.target.physicalCursor().epoch).toBe(sendCommit.forkInstalled!.epoch)
  expect(await firstMsg.target.reads.submission('first-1')).toBeDefined()

  await reopenedPlain.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: plain.targetRecord.lease.runtimeFence,
    items: []
  })
  expect(reopenedPlain.physicalCursor().epoch).toBe(await database.sessionEpoch('chat-epoch-plain'))
  const replacedHistory = await reopenedPlain.history({ direction: 'tail', limit: 10 })
  expect(replacedHistory.result.ok).toBe(true)
  if (replacedHistory.result.ok) {
    expect(replacedHistory.result.page.items.length).toBe(0)
  }
})
