import { DatabaseSync } from 'node:sqlite'

export function removeOversizedRecordSet(path) {
  const db = new DatabaseSync(path)
  db.prepare('DELETE FROM agent_session_records WHERE session_id = ?').run('sess-oversized')
  db.close()
}

export function seedOversizedRecordSet(path) {
  const db = new DatabaseSync(path)
  const record = {
    schemaVersion: 2,
    sessionId: 'sess-oversized',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'folder'
    },
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: `/home/work/${'a'.repeat(70 * 2 ** 20)}` },
    createdAt: 100,
    updatedAt: 200,
    lease: {
      sessionId: 'sess-oversized',
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'test-key',
      claimStatus: 'live',
      unreconciled: false,
      deathEvidence: null
    }
  }
  db.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run(
    'sess-oversized',
    JSON.stringify(record)
  )
  db.close()
}
