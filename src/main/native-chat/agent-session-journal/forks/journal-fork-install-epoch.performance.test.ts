import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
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

// Guards PR #68957: fork install commits carry the installed physical epoch, so SqlAgentSessionJournal
// must not issue an extra database.sessionEpoch lookup on plain or first-message fork install.
it('skips database.sessionEpoch on fork install and retains it for ordinary epoch-replace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-fork-epoch-perf-'))
  roots.push(root)
  const store = await openTestAgentSessionRecordStore(root)
  const database = await openTestAgentSessionDatabase(root)
  const sourceId = 'chat-epoch-perf-src'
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

  const sessionEpochSpy = vi.spyOn(database, 'sessionEpoch')
  const plain = await stageInto('chat-epoch-perf-plain', '4')
  const plainCommit = await plain.target.write({ kind: 'fork-install' }, () => ({
    receipt: plain.receipt,
    forkInstall: plain.installation
  }))
  expect(plain.target.physicalCursor().epoch).toBe(plainCommit.forkInstalled!.epoch)
  expect(sessionEpochSpy).toHaveBeenCalledTimes(0)

  const firstMsg = await stageInto('chat-epoch-perf-send', '5')
  const sendCommit = await firstMsg.target.write(
    {
      kind: 'submission',
      input: {
        clientMessageId: 'first-1',
        fence: firstMsg.targetRecord.lease.runtimeFence,
        origin: 'client',
        body: textMessage('follow-up'),
        payloadFingerprint: agentSessionSendBodyFingerprint(
          'chat-epoch-perf-send',
          textMessage('follow-up')
        )
      }
    },
    () => ({ receipt: firstMsg.receipt, forkInstall: firstMsg.installation })
  )
  expect(firstMsg.target.physicalCursor().epoch).toBe(sendCommit.forkInstalled!.epoch)
  expect(sessionEpochSpy).toHaveBeenCalledTimes(0)

  await plain.target.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: plain.targetRecord.lease.runtimeFence,
    items: []
  })
  expect(sessionEpochSpy).toHaveBeenCalledTimes(1)
  expect(sessionEpochSpy).toHaveBeenCalledWith('chat-epoch-perf-plain')
})
