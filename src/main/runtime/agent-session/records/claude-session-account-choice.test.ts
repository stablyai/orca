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
  await store.updateRecord(sessionId, {
    kind: 'claude-account',
    expectedFence: founded.record.lease.runtimeFence,
    account: { accountId: 'b' }
  })
  await closeTestAgentSessionRecordStores()
  store = await openTestAgentSessionRecordStore(root)
  const pinned = store.requireWritableRecord(sessionId)
  expect(pinned.claudeAccount).toEqual({ accountId: 'b' })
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
