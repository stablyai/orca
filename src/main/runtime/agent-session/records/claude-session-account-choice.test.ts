import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from './agent-session-record-store-test-harness'
import { claudeSessionAccountTarget } from './claude-session-account-choice'
import {
  encodeAgentSessionRecord,
  decodePersistedAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isPersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { createSavedStructuredStatusGroup } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-saved-status'
import type { StatusPublication } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-status-feed-deps'
import {
  HOST_TEST_NOW as now,
  HOST_TEST_SESSION as sessionId,
  HOST_TEST_LOCATION as location,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

it('persists a session account and refuses a change after the owner reservation wins', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-session-account-'))
  onTestFinished(async () => {
    await closeTestAgentSessionRecordStores()
    await rm(root, { recursive: true, force: true })
  })
  let store = await openTestAgentSessionRecordStore(root)
  const request = {
    sessionId,
    location,
    provider: 'claude' as const,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: 'spawn-a',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'pid-absent' as const },
    operation: { callerKey: 'client-1', operationId: hostTestOperationId(), fingerprint: 'found' },
    now
  }
  const founded = await store.founding.commit(request)
  const pins: unknown[] = []
  const publish = createSavedStructuredStatusGroup(
    () => ({ sessions: new Map() }),
    new Map<string, StatusPublication>(),
    () => {},
    (event) => {
      if (event.type === 'status') {
        pins.push(event.session.claudeAccount)
      }
    }
  )
  const seed = () => publish((emit) => emit(store.getConversation(sessionId)!))
  seed()
  await store.updateRecord(sessionId, {
    kind: 'claude-account',
    expectedFence: founded.record.lease.runtimeFence,
    account: { accountId: 'b' }
  })
  seed()
  seed()
  expect(pins).toEqual([undefined, { accountId: 'b' }])
  await closeTestAgentSessionRecordStores()
  store = await openTestAgentSessionRecordStore(root)
  const pinned = store.requireWritableRecord(sessionId)
  seed()
  expect(pins).toEqual([undefined, { accountId: 'b' }])
  expect(pinned.claudeAccount).toEqual({ accountId: 'b' })
  const stored = encodeAgentSessionRecord(pinned)
  expect(stored.schemaVersion).toBe(3)
  expect(isPersistedAgentSessionRecord(stored)).toBe(true)
  expect(decodePersistedAgentSessionRecord(stored).record.claudeAccount).toEqual({ accountId: 'b' })
  expect(decodePersistedAgentSessionRecord({ ...stored, schemaVersion: 2 }).normalized).toBe(true)
  const target = claudeSessionAccountTarget(pinned, store)!
  expect(target.accountId).toBe('b')
  expect(target.current()).toBe(true)
  const reserved = await store.reserveOwner({
    ...request,
    expectedFence: pinned.lease.runtimeFence,
    operation: { ...request.operation, operationId: hostTestOperationId(), fingerprint: 'start' }
  })
  expect(reserved.record.claudeAccount).toEqual({ accountId: 'b' })
  expect(target.current()).toBe(false)
  await expect(
    store.updateRecord(sessionId, {
      kind: 'claude-account',
      expectedFence: reserved.record.lease.runtimeFence,
      account: { accountId: 'a' }
    })
  ).rejects.toThrow('agent_session_checkpoint_stale')
  expect(store.requireWritableRecord(sessionId).claudeAccount).toEqual({ accountId: 'b' })
})
