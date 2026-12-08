import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  openTestAgentSessionRecordStore,
  closeTestAgentSessionDatabase
} from './agent-session-record-store-test-harness'
import type { KnowledgeFlushState } from '../../../../shared/knowledge/knowledge-flush-state'

it('retains flush provenance across reopen, fences its replacement, and hides it from conversation views', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-flush-record-'))
  try {
    let store = await openTestAgentSessionRecordStore(directory)
    await store.reserveOwner({
      sessionId: 'session-alpha',
      provider: 'claude',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'fixture-folder',
        workspaceKind: 'folder'
      },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: join(directory, 'account') },
      expectedFence: null,
      spawnToken: 'fixture-spawn',
      claimKeyId: 'fixture-key',
      handoffOperationId: null,
      probe: { outcome: 'indeterminate', reason: 'fixture' },
      operation: {
        callerKey: 'fixture',
        operationId: '1800000000000-123e4567e89b42d3a456426614174001',
        fingerprint: 'fixture'
      },
      now: 1_800_000_000_000
    })
    const state: KnowledgeFlushState = {
      flushId: '123e4567-e89b-42d3-a456-426614174002',
      commandMessageId: 'fixture-compact',
      sessionId: 'session-alpha',
      epoch: 'fixture-epoch',
      fence: 1,
      phase: 'prepared',
      source: {
        format: 'knowledge-delegation-v1',
        rootSessionId: 'session-alpha',
        rootTurnKey: 'original-owner-turn',
        writesEnabled: true,
        audience: { kind: 'owner-private', botId: 'fixture-bot', sessionId: 'session-alpha' }
      }
    }
    await store.updateRecord('session-alpha', {
      kind: 'knowledge-flush',
      value: state,
      expectedFence: 1,
      expectedFlushId: null,
      now: 1_800_000_000_001
    })
    await closeTestAgentSessionDatabase(directory)
    store = await openTestAgentSessionRecordStore(directory)
    expect(store.getRecord('session-alpha')?.knowledgeFlush).toEqual(state)
    expect(store.getConversation('session-alpha')).not.toHaveProperty('knowledgeFlush')
    await expect(
      store.updateRecord('session-alpha', {
        kind: 'knowledge-flush',
        value: { ...state, phase: 'finished' },
        expectedFence: 2,
        expectedFlushId: state.flushId,
        now: 1_800_000_000_002
      })
    ).rejects.toThrow('changed before commit')
    await expect(
      store.updateRecord('session-alpha', {
        kind: 'knowledge-flush',
        value: { ...state, phase: 'finished' },
        expectedFence: 1,
        expectedFlushId: null,
        now: 1_800_000_000_002
      })
    ).rejects.toThrow('changed before commit')
    expect(store.getRecord('session-alpha')?.knowledgeFlush).toEqual(state)
  } finally {
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
