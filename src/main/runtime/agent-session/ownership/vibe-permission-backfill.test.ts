import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../records/agent-session-record-store-test-harness'
import {
  readPersistedTestAgentSessionStore,
  seedTestAgentSessionRecordStore
} from '../records/agent-session-record-store-persistence.test-fixture'
import { encodeAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'

it('backfills legacy Vibe Auto as Ask through SQL save and reopen without changing explicit Smart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vibe-permission-backfill-'))
  const legacy = agentSessionRecordFixture({
    sessionId: 'legacy-options',
    provider: 'mistral-vibe',
    options: { permissionMode: 'auto', model: 'fixture' }
  })
  try {
    await seedTestAgentSessionRecordStore(directory, {
      records: [
        legacy,
        {
          ...legacy,
          sessionId: 'legacy-top',
          lease: { ...legacy.lease, sessionId: 'legacy-top' },
          permissionMode: 'auto'
        },
        encodeAgentSessionRecord(
          agentSessionRecordFixture({
            sessionId: 'smart-session',
            provider: 'mistral-vibe',
            permissionMode: 'auto'
          })
        ),
        agentSessionRecordFixture({
          sessionId: 'claude-session',
          options: { permissionMode: 'auto' }
        })
      ]
    })
    const store = await openTestAgentSessionRecordStore(directory)
    await store.backfillChatPermissionModes(() => true)
    expect(store.getRecord('legacy-options')).toMatchObject({
      permissionMode: 'ask',
      options: { model: 'fixture' }
    })
    expect(store.getRecord('legacy-options')?.options).not.toHaveProperty('permissionMode')
    expect(store.getRecord('legacy-top')?.permissionMode).toBe('ask')
    expect(store.getRecord('smart-session')?.permissionMode).toBe('auto')
    expect(store.getRecord('claude-session')?.permissionMode).toBe('auto')
    await closeTestAgentSessionDatabase(directory)
    const persisted = await readPersistedTestAgentSessionStore(directory)
    expect(persisted.records['legacy-options'].permissionMode).toBe('ask')
    expect(persisted.records['smart-session'].permissionMode).toBe('smart-approve')
    const reopened = await openTestAgentSessionRecordStore(directory)
    await reopened.backfillChatPermissionModes(() => true)
    expect(reopened.getRecord('legacy-options')?.permissionMode).toBe('ask')
    expect(reopened.getRecord('smart-session')?.permissionMode).toBe('auto')
    expect(reopened.getRecord('claude-session')?.permissionMode).toBe('auto')
  } finally {
    await closeTestAgentSessionDatabase(directory)
    rmSync(directory, { recursive: true, force: true })
  }
})
