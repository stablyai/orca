import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { projectStructuredAgentSessionMessages } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import { structuredAgentSessionForkBoundary } from '../../agent-session-wire/acquisition/structured-agent-session-fork-boundary'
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

async function createLiveRecord(
  store: AgentSessionRecordStore,
  sessionId: string,
  operationSuffix = '1'
) {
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
    spawnToken: `spawn-${operationSuffix}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: `${BASE_TIME}-${operationSuffix.repeat(32)}`,
      fingerprint: `fp-${operationSuffix}`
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
      spawnToken: `spawn-${operationSuffix}`
    },
    now: BASE_TIME
  })
  return store.proveOwner({
    sessionId,
    fence,
    link: {
      linkId: `link-${operationSuffix}`,
      handle: claudeProviderHandle(`provider-${operationSuffix}`, null),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: BASE_TIME
    },
    launchAccount: { kind: 'untracked' },
    now: BASE_TIME
  })
}

async function openFreshJournal(prefix: string, sessionId: string, operationSuffix = '1') {
  const root = await mkdtemp(join(tmpdir(), `orca-m2-${prefix}-`))
  roots.push(root)
  const clock = {
    value: BASE_TIME,
    tick(ms = 100) {
      this.value += ms
      return this.value
    }
  }
  const store = await openTestAgentSessionRecordStore(root)
  const record = await createLiveRecord(store, sessionId, operationSuffix)
  const database = await openTestAgentSessionDatabase(root)
  const journal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle(`provider-${operationSuffix}`, null)
    },
    now: () => clock.value
  })
  openJournals.push(journal)
  return { root, store, database, record, journal, clock }
}

const message = (text: string) => ({
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text }]
})

describe('a fork of a chat with a message a Stop cut off', () => {
  it('carries the message, not the notice', async () => {
    const sourceSessionId = 'chat-not-answered-src'
    const {
      store,
      database,
      record,
      journal: source,
      clock
    } = await openFreshJournal('not-answered', sourceSessionId, '3')
    const fence = record.lease.runtimeFence
    const send = async (id: string, text: string) => {
      clock.tick()
      await source.appendSubmission({
        clientMessageId: id,
        fence,
        origin: 'client',
        body: message(text),
        payloadFingerprint: agentSessionSendBodyFingerprint(sourceSessionId, message(text))
      })
    }
    await send('m1', 'first question')
    await source.resolveDispatch({
      clientMessageId: 'm1',
      fence,
      state: 'accepted',
      providerIdentity: { provider: 'claude', sessionId: sourceSessionId, uuid: 'user-1' }
    })
    const turn = await source.appendItem(
      { provider: 'claude', sessionId: sourceSessionId, uuid: 'turn-1' },
      { kind: 'turn', turnId: 'turn-1', state: 'running', userItemId: 'orca:m1' },
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await send('m2', 'stopped message')
    // Accepted in no turn, marked as a Stop's, as the ACP host settles it.
    await source.resolveDispatch({
      clientMessageId: 'm2',
      fence,
      state: 'accepted',
      providerIdentity: { provider: 'orca', clientMessageId: 'm2' },
      notAnswered: 'stop'
    })
    const assistant = await source.appendItem(
      { provider: 'claude', sessionId: sourceSessionId, uuid: 'reply-1' },
      {
        kind: 'message',
        role: 'assistant',
        state: 'completed',
        blocks: [{ type: 'text', text: 'reply' }]
      },
      { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
    )
    await source.appendItem(
      { provider: 'claude', sessionId: sourceSessionId, uuid: 'turn-1' },
      {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'interrupted',
        outcome: 'cancellation',
        userItemId: 'orca:m1',
        completedAt: clock.tick()
      },
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    expect(await source.reads.submission('m2')).toMatchObject({ notAnswered: 'stop' })

    const targetSessionId = 'chat-not-answered-dst'
    const targetRecord = await createLiveRecord(store, targetSessionId, '4')
    const target = await SqlAgentSessionJournal.open({
      database,
      identity: {
        sessionId: targetSessionId,
        workspaceId: WORKSPACE_ID,
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle('provider-target', null)
      },
      now: () => clock.value
    })
    openJournals.push(target)
    const read = await source.reads.forkBoundary(assistant.itemId, undefined, true)
    const boundary = structuredAgentSessionForkBoundary(
      read.snapshot,
      record,
      assistant.itemId,
      'tip'
    )
    expect(boundary).not.toBeNull()
    const copy = await database.prepareForkCopy({
      source: {
        sessionId: sourceSessionId,
        throughItemId: assistant.itemId,
        capability: 'tip',
        retained: boundary!.retained,
        location: record.location,
        submissionsToken: read.submissionsToken
      }
    })
    const installation = await target.stageFork(copy, {
      fence: targetRecord.lease.runtimeFence,
      operationId: `${BASE_TIME}-${'9'.repeat(32)}`,
      fingerprint: 'fork-fp-1'
    })
    const receipt = store.conversationReceipts.forkBoundary(targetSessionId, {
      sessionId: sourceSessionId,
      itemId: assistant.itemId,
      childBoundary: { kind: 'start' }
    })
    await target.write({ kind: 'fork-install' }, () => ({ receipt, forkInstall: installation }))

    const page = await target.history({ direction: 'tail', limit: 20 })
    if (!page.result.ok) {
      throw new Error('history read failed')
    }
    const { items, submissions } = page.result.page
    const drawn = projectStructuredAgentSessionMessages(items, [], submissions)
      .filter(({ role }) => role === 'user')
      .map(({ blocks, notAnswered }) => ({
        text: blocks.map((block) => (block.type === 'text' ? block.text : '')).join(''),
        notAnswered
      }))
    expect(drawn).toEqual([
      { text: 'first question', notAnswered: undefined },
      { text: 'stopped message', notAnswered: undefined }
    ])
  })
})
