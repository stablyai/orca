import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { WorkerPermissionCommitState } from '../../../persistence/loading-store/profile-preferences/worker-permission-commit-state'
import { workerPermissionForLaunch } from '../../rpc/methods/orchestration/worker/start/worker-chat-permission'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionOwnerProbe } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type {
  AgentSessionExecutionLocation,
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecordStore } from './agent-session-record-store'
import {
  closeTestAgentSessionRecordStores,
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from './agent-session-record-store-test-harness'
import {
  readPersistedTestAgentSessionStore,
  withTestAgentSessionDatabase
} from './agent-session-record-store-persistence.test-fixture'
import type { AgentSessionReserveRequest } from '../ownership/agent-session-reservation-admission'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

const NOW = 1_800_000_000_000

const NATIVE: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'workspace-1',
  workspaceKind: 'git-worktree'
}
const WSL: AgentSessionExecutionLocation = { ...NATIVE, wslDistro: 'Ubuntu-22.04' }
const SSH: AgentSessionExecutionLocation = { ...NATIVE, executionHostId: 'ssh:build-box' }
const FOLDER: AgentSessionExecutionLocation = {
  ...NATIVE,
  workspaceId: 'workspace-2',
  workspaceKind: 'folder'
}

const MATCHED: AgentSessionOwnerProbe = { outcome: 'identity-matched', matchedOn: ['spawn-token'] }
const INDETERMINATE: AgentSessionOwnerProbe = { outcome: 'indeterminate', reason: 'no answer' }

let counter = 0

function operationId(now = NOW): string {
  counter += 1
  return `${now}-${String(counter)
    .padStart(32, '0')
    .replaceAll(/[^0-9a-f]/g, '0')}`
}

function reserveRequest(
  overrides: Partial<AgentSessionReserveRequest> = {}
): AgentSessionReserveRequest {
  return {
    sessionId: 'session-alpha',
    location: NATIVE,
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
    expectedFence: null,
    spawnToken: 'spawn-a',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: INDETERMINATE,
    operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-1' },
    now: NOW,
    ...overrides
  }
}

function processIdentity(
  overrides: Partial<AgentSessionProcessIdentity> = {}
): AgentSessionProcessIdentity {
  return {
    hostId: 'local',
    pid: 4242,
    processStartTimeMs: 1_700_000_000_000,
    spawnToken: 'spawn-a',
    ...overrides
  }
}

function handleLink(
  overrides: Partial<AgentSessionProviderHandleLink> = {}
): AgentSessionProviderHandleLink {
  return {
    linkId: 'link-1',
    handle: claudeProviderHandle('provider-session-1', 'leaf-1'),
    origin: 'created',
    mintedAtFence: 1,
    observedAt: NOW,
    ...overrides
  }
}

let directory: string

async function open(hostId = 'local'): Promise<AgentSessionRecordStore> {
  return openTestAgentSessionRecordStore(directory, { hostId })
}

async function establishOwner(
  store: AgentSessionRecordStore,
  overrides: Partial<AgentSessionReserveRequest> = {}
): Promise<AgentSessionRecord> {
  const reserved = await store.reserveOwner(reserveRequest(overrides))
  const fence = reserved.record.lease.runtimeFence
  const sessionId = reserved.record.sessionId
  await store.commitProcessIdentity({
    sessionId,
    fence,
    process: processIdentity({ spawnToken: reserved.record.lease.reservedSpawnToken ?? 'spawn-a' }),
    now: NOW
  })
  return store.proveOwner({
    sessionId,
    fence,
    link: handleLink({
      mintedAtFence: fence,
      ...(overrides.provider === 'codex' && { handle: codexProviderHandle(sessionId) })
    }),
    launchAccount: { kind: 'untracked' },
    now: NOW
  })
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-agent-session-store-'))
})

afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  await rm(directory, { recursive: true, force: true })
})

describe('acquisition path', () => {
  it('replays a successful reservation using its saved session when the retry proposes another id', async () => {
    const store = await open()
    const request = reserveRequest()
    await store.reserveOwner(request)
    await store.commitOperationReceipt(
      store.operationOutcomeReceipt({
        callerKey: request.operation.callerKey,
        operationId: request.operation.operationId,
        outcome: { status: 'succeeded', sessionId: 'session-alpha' }
      })
    )
    const replay = await store.reserveOwner({ ...request, sessionId: 'session-beta' })
    expect(replay.disposition).toBe('replayed')
    expect(replay.record.sessionId).toBe('session-alpha')
    expect(store.getRecord('session-beta')).toBeNull()
  })

  it.each(['relay', 'workload', 'daemon', 'none'])(
    'checks the last proved account after a crash with run change %s',
    async (change) => {
      let store = await open()
      const sessionId = reserveRequest().sessionId
      const first = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/a' }
      const selected = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/b' }
      const original = {
        kind: 'relayed' as const,
        relayId: 'relay-a',
        workload: 'lease-a',
        daemon: { instance: 'd1', pid: 500, startedAtMs: 1000 }
      }
      const replacement = {
        ...original,
        ...(change === 'relay'
          ? { relayId: 'relay-b' }
          : change === 'workload'
            ? { workload: 'lease-b' }
            : change === 'daemon'
              ? { daemon: { ...original.daemon, instance: 'd2' } }
              : {})
      }
      const commit = async (placement: typeof original) => {
        const lease = store.getRecord(sessionId)?.lease
        const spawnToken = operationId()
        const { record } = await store.reserveOwner(
          reserveRequest({
            expectedFence: lease?.runtimeFence ?? null,
            probe: lease?.ownerProcess
              ? { outcome: 'pid-absent' }
              : { outcome: 'reservation-unused' },
            spawnToken
          })
        )
        const fence = record.lease.runtimeFence
        await store.commitProcessIdentity({
          sessionId,
          fence,
          process: processIdentity({ spawnToken }),
          placement,
          now: NOW
        })
        return fence
      }
      const prove = (fence: number, reattach: boolean) => {
        const home = reattach ? selected : first
        return store.proveOwner({
          sessionId,
          fence,
          now: NOW,
          ...(reattach ? {} : { link: handleLink() }),
          launchAccount: reattach
            ? { kind: 'kept', accountAcquisitionGeneration: `g${fence}` }
            : {
                kind: 'fresh',
                route: 'managed',
                accountHome: home,
                accountAcquisition: {
                  generation: `g${fence}`,
                  recipe: { route: 'managed', accountId: 'a', home: home.path }
                }
              }
        })
      }
      await prove(await commit(original), false)
      const kept = await prove(await commit(original), true)
      expect(kept.launchedAccount).toEqual({
        fence: 2,
        accountHome: first,
        route: 'managed',
        accountId: 'a'
      })
      expect(kept.acquiredAccount).toMatchObject({
        fence: 2,
        generation: 'g2',
        recipe: { accountId: 'a', home: first.path }
      })
      const expectedFence = await commit(replacement)
      expect(store.getRecord(sessionId)?.launchedAccount).toEqual(kept.launchedAccount)
      await closeTestAgentSessionRecordStores()
      store = await open()
      await store.reconcileOnRestart({ probe: async () => INDETERMINATE, now: NOW + 1 })
      await store.updateRecord(sessionId, {
        kind: 'release-unproven',
        args: { expectedFence, now: NOW + 1 }
      })
      const recovered = await prove(await commit(replacement), true)
      if (change === 'none') {
        expect(recovered.launchedAccount?.accountHome).toEqual(first)
        expect(recovered.acquiredAccount).toMatchObject({ recipe: { accountId: 'a' } })
        return
      }
      expect(recovered.launchedAccount).toBeUndefined()
      expect(recovered.acquiredAccount).toBeUndefined()
    }
  )

  it('accepts provider proof only for the reserved provider at the current fence', async () => {
    const store = await open()
    await store.reserveOwner(reserveRequest())
    await store.commitProcessIdentity({
      sessionId: 'session-alpha',
      fence: 1,
      process: processIdentity(),
      now: NOW
    })

    await expect(
      store.proveOwner({
        sessionId: 'session-alpha',
        fence: 1,
        link: handleLink({
          handle: codexProviderHandle('thread-1')
        }),
        launchAccount: { kind: 'untracked' },
        now: NOW
      })
    ).rejects.toThrow('agent_session_provider_handle_provider_mismatch')
    await expect(
      store.proveOwner({
        sessionId: 'session-alpha',
        fence: 1,
        link: handleLink({ mintedAtFence: 2 }),
        launchAccount: { kind: 'untracked' },
        now: NOW
      })
    ).rejects.toThrow('agent_session_provider_handle_stale_fence')
  })
})

describe('concurrent claims', () => {
  it('grants exactly one of two concurrent reservations at the next fence', async () => {
    const store = await open()
    await establishOwner(store)
    const request = () =>
      reserveRequest({
        expectedFence: 1,
        probe: { outcome: 'pid-absent' },
        spawnToken: 'spawn-b',
        operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-2' }
      })
    const results = await Promise.allSettled([
      store.reserveOwner(request()),
      store.reserveOwner(request())
    ])
    const granted = results.filter((result) => result.status === 'fulfilled')
    expect(granted).toHaveLength(1)
    const refused = results.find((result) => result.status === 'rejected')
    expect((refused as PromiseRejectedResult).reason.message).toBe('agent_session_checkpoint_stale')
    expect(store.getRecord('session-alpha')?.lease.runtimeFence).toBe(2)
  })

  it('refuses the same operation id carrying different parameters', async () => {
    const store = await open()
    const operationId_ = operationId()
    await store.reserveOwner(
      reserveRequest({
        operation: { callerKey: 'client-1', operationId: operationId_, fingerprint: 'fp-1' }
      })
    )
    await expect(
      store.reserveOwner(
        reserveRequest({
          sessionId: 'session-beta',
          operation: { callerKey: 'client-1', operationId: operationId_, fingerprint: 'fp-9' }
        })
      )
    ).rejects.toThrow('agent_session_operation_conflict')
  })

  it('never keeps a change in memory that failed to commit to disk', async () => {
    const store = await open()
    await establishOwner(store)
    const before = store.getRecord('session-alpha')
    const persistedBefore = await readPersistedTestAgentSessionStore(directory)
    // Fail the record update inside commit, like full-disk/I/O failure.
    await withTestAgentSessionDatabase(directory, (db) =>
      db.exec(
        "CREATE TRIGGER fail_record_write BEFORE UPDATE ON agent_session_records BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"
      )
    )
    await expect(store.setConversationName('session-alpha', 'renamed')).rejects.toThrow(
      'disk I/O error'
    )
    expect(store.getRecord('session-alpha')).toBe(before)
    expect(await readPersistedTestAgentSessionStore(directory)).toEqual(persistedBefore)
  })
})

describe('expiry is not eviction', () => {
  it('never grants a second owner on a lapsed deadline alone', async () => {
    const store = await open()
    const owned = await establishOwner(store)
    const wellPastDeadline = owned.lease.leaseDeadlineAt + 60 * 60 * 1000
    for (const probe of [INDETERMINATE, MATCHED] as const) {
      await expect(
        store.reserveOwner(
          reserveRequest({
            expectedFence: 1,
            probe,
            now: wellPastDeadline,
            operation: {
              callerKey: 'client-1',
              operationId: operationId(wellPastDeadline),
              fingerprint: 'fp-2'
            }
          })
        )
      ).rejects.toThrow(/agent_session_(ownership_unknown|conflict)/)
    }
    expect(store.getRecord('session-alpha')?.lease.runtimeFence).toBe(1)

    const evicted = await store.evictProvenDeadOwner({
      sessionId: 'session-alpha',
      expectedFence: 1,
      probe: { outcome: 'pid-absent' },
      now: wellPastDeadline
    })
    expect(evicted.lease).toMatchObject({ runtimeFence: 2, claimStatus: 'released' })
    expect(evicted.lease.deathEvidence?.kind).toBe('pid-absent')
  })
})

describe('restart reconciliation', () => {
  it('keeps recovery pending across receipts and real writer restarts, without invalidating observers', async () => {
    await establishOwner(await open())
    await closeTestAgentSessionDatabase(directory)
    let store = await open()
    await store.setConversationName('session-alpha', 'retained name')
    expect(
      (await readPersistedTestAgentSessionStore(directory)).records['session-alpha'].lease
    ).toMatchObject({ runtimeFence: 1, unreconciled: true })
    await expect(
      store.renewLease({
        sessionId: 'session-alpha',
        fence: 1,
        childProbe: MATCHED,
        now: NOW + 100
      })
    ).rejects.toThrow('execution_owner_reconciling')

    // A second real installation must retain debt that the first one did not complete.
    await closeTestAgentSessionDatabase(directory)
    store = await open()
    await store.reconcileOnRestart({ probe: async () => MATCHED, now: NOW + 500 })
    await expect(
      store.renewLease({
        sessionId: 'session-alpha',
        fence: 1,
        childProbe: MATCHED,
        now: NOW + 600
      })
    ).resolves.toMatchObject({ lease: { runtimeFence: 1, ownerProcess: { pid: 4242 } } })
    const database = await openTestAgentSessionDatabase(directory)
    expect((await database.loadRecords()).records.get('session-alpha')?.lease.unreconciled).toBe(
      false
    )
    expect(
      (await readPersistedTestAgentSessionStore(directory)).records['session-alpha'].lease
    ).toMatchObject({ runtimeFence: 1, unreconciled: false, ownerProcess: { pid: 4242 } })

    await closeTestAgentSessionDatabase(directory)
    store = await open()
    await expect(
      store.renewLease({
        sessionId: 'session-alpha',
        fence: 1,
        childProbe: MATCHED,
        now: NOW + 700
      })
    ).rejects.toThrow('execution_owner_reconciling')
  })

  it('rejects a held restart verdict after an ordinary record change', async () => {
    await establishOwner(await open())
    const store = await open()
    const probe = Promise.withResolvers<AgentSessionOwnerProbe>()
    const started = Promise.withResolvers<void>()
    const stale = store.reconcileOnRestart({
      probe: async () => {
        started.resolve()
        return probe.promise
      },
      now: NOW + 1_000
    })
    await started.promise
    await store.setConversationName('session-alpha', 'new name')
    probe.resolve({ outcome: 'pid-absent' })
    expect(await stale).toEqual(new Map())
    expect(
      (await readPersistedTestAgentSessionStore(directory)).records['session-alpha']
    ).toMatchObject({
      conversationName: 'new name',
      lease: {
        runtimeFence: 1,
        claimStatus: 'live',
        unreconciled: true,
        ownerProcess: { pid: 4242, spawnToken: 'spawn-a' }
      }
    })
    await store.reconcileOnRestart({ probe: async () => MATCHED, now: NOW + 1_100 })
    await expect(
      store.renewLease({
        sessionId: 'session-alpha',
        fence: 1,
        childProbe: MATCHED,
        now: NOW + 1_200
      })
    ).resolves.toMatchObject({ lease: { runtimeFence: 1 } })
  })

  it('never applies a stale restart probe to a lease another reconcile already settled', async () => {
    await establishOwner(await open())
    const store = await open()
    let releaseProbe!: (probe: AgentSessionOwnerProbe) => void
    let markProbeStarted!: () => void
    const probeStarted = new Promise<void>((resolve) => (markProbeStarted = resolve))
    const probeResult = new Promise<AgentSessionOwnerProbe>((resolve) => (releaseProbe = resolve))
    const stale = store.reconcileOnRestart({
      probe: async () => {
        markProbeStarted()
        return probeResult
      },
      now: NOW + 1_000
    })

    await probeStarted
    const settled = await store.reconcileOnRestart({ probe: async () => MATCHED, now: NOW + 500 })
    expect(settled.get('session-alpha')?.lease).toMatchObject({ claimStatus: 'live' })

    releaseProbe({ outcome: 'pid-absent' })
    expect(await stale).toEqual(new Map())
    const persisted = await readPersistedTestAgentSessionStore(directory)
    expect(persisted.records['session-alpha'].lease).toMatchObject({
      runtimeFence: 1,
      claimStatus: 'live',
      ownerProcess: { pid: 4242, spawnToken: 'spawn-a' },
      unreconciled: false
    })
  })
})

describe('host and workspace isolation', () => {
  it.each([
    ['WSL', WSL],
    ['SSH', SSH],
    ['another workspace', FOLDER],
    ['another workspace kind', { ...NATIVE, workspaceKind: 'folder' }]
  ] as const)('refuses to move one session id to %s', async (_name, location) => {
    const store = await open()
    await establishOwner(store)
    await expect(
      store.reserveOwner(
        reserveRequest({
          location,
          expectedFence: 1,
          probe: { outcome: 'pid-absent' },
          operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-2' }
        })
      )
    ).rejects.toThrow('agent_session_conflict')
  })
})

describe('chat delete', () => {
  it("never reuses a deleted chat's id, even after the store reopens", async () => {
    const store = await open()
    const owned = await establishOwner(store)
    await store.evictProvenDeadOwner({
      sessionId: 'session-alpha',
      expectedFence: 1,
      probe: { outcome: 'pid-absent' },
      now: owned.lease.leaseDeadlineAt + 60 * 60 * 1000
    })

    expect(
      await store.forgetChat({
        chatId: 'session-alpha',
        sessionIds: ['session-alpha'],
        conversations: () => []
      })
    ).toBe(true)
    expect(store.getRecord('session-alpha')).toBeNull()
    await closeTestAgentSessionDatabase(directory)
    const reopened = await open()

    await expect(reopened.reserveOwner(reserveRequest())).rejects.toThrow('agent_session_deleted')
    expect(reopened.getRecord('session-alpha')).toBeNull()
  })
})

describe('workspace location rekey', () => {
  it('atomically rekeys records, journal_chat_state, and indexes across reopen and isolates remote host twins', async () => {
    const db = await openTestAgentSessionDatabase(directory)
    const store = await open()
    const localFolder: AgentSessionExecutionLocation = {
      ...WSL,
      workspaceId: 'folder:ws-1',
      workspaceKind: 'folder'
    }
    const sshTwin: AgentSessionExecutionLocation = {
      ...SSH,
      workspaceId: 'folder:ws-1',
      workspaceKind: 'folder'
    }
    const reserved = await store.reserveOwner(
      reserveRequest({
        sessionId: 'session-local',
        location: localFolder,
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/dev/.gemini' },
        spawnToken: 'spawn-local',
        operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-local' }
      })
    )
    await store.commitProcessIdentity({
      sessionId: 'session-local',
      fence: reserved.record.lease.runtimeFence,
      process: processIdentity({ spawnToken: 'spawn-local' }),
      now: NOW
    })
    await store.proveOwner({
      sessionId: 'session-local',
      fence: reserved.record.lease.runtimeFence,
      link: handleLink({
        mintedAtFence: reserved.record.lease.runtimeFence,
        handle: { transport: 'acp', agent: 'antigravity', nativeId: 'agy-1' }
      }),
      launchAccount: { kind: 'untracked' },
      now: NOW
    })
    await db.openSession(
      {
        sessionId: 'session-local',
        workspaceId: localFolder.workspaceId,
        hostId: 'local',
        agent: 'antigravity',
        providerHandle: { transport: 'acp', agent: 'antigravity', nativeId: 'agy-1' }
      },
      NOW
    )
    await store.reserveOwner(
      reserveRequest({
        sessionId: 'session-ssh',
        location: sshTwin,
        spawnToken: 'spawn-ssh',
        operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-ssh' }
      })
    )
    await db.openSession(
      {
        sessionId: 'session-ssh',
        workspaceId: sshTwin.workspaceId,
        hostId: sshTwin.executionHostId,
        agent: 'codex',
        providerHandle: null
      },
      NOW
    )

    const migrated: AgentSessionExecutionLocation = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'repo-anchor::/projects/acme::workspace:ws-1',
      workspaceKind: 'git-worktree'
    }
    const rekey = {
      fromWorkspaceId: localFolder.workspaceId,
      toWorkspaceId: migrated.workspaceId,
      toWorkspaceKind: migrated.workspaceKind,
      executionHostId: 'local' as const,
      toWslDistro: null
    }

    expect(await store.rekeyWorkspaceLocations([rekey])).toEqual(['session-local'])
    expect(store.listWorkspaceSessions(migrated)).toEqual({
      sessionIds: ['session-local'],
      hasUnreadable: false
    })
    expect(store.listWorkspaceSessions(localFolder)).toEqual({
      sessionIds: [],
      hasUnreadable: false
    })
    expect(store.getRecord('session-ssh')?.location).toEqual(sshTwin)
    // Repeated call hits the in-memory workspace index and returns empty immediately.
    expect(await store.rekeyWorkspaceLocations([rekey])).toEqual([])

    const renewed = await store.renewLease({
      sessionId: 'session-local',
      fence: reserved.record.lease.runtimeFence,
      childProbe: MATCHED,
      now: NOW + 5_000
    })
    expect(renewed.location).toEqual(migrated)

    await closeTestAgentSessionDatabase(directory)
    const chatStateRows = await withTestAgentSessionDatabase(directory, (sqlite) =>
      sqlite
        .prepare('SELECT session_id, workspace_id FROM journal_chat_state ORDER BY session_id')
        .all()
    )
    expect(chatStateRows).toEqual([
      { session_id: 'session-local', workspace_id: migrated.workspaceId },
      { session_id: 'session-ssh', workspace_id: sshTwin.workspaceId }
    ])

    const reopened = await open()
    expect(reopened.listWorkspaceSessions(migrated)).toEqual({
      sessionIds: ['session-local'],
      hasUnreadable: false
    })
    expect(reopened.getRecord('session-ssh')?.location).toEqual(sshTwin)
  })
})

function releaseWorker(store: AgentSessionRecordStore, sessionId: string) {
  return store.evictProvenDeadOwner({
    sessionId,
    expectedFence: 1,
    probe: { outcome: 'pid-absent' },
    now: NOW + 1
  })
}

it('retains worker origin through release, failed reattachment and reload, and protects a concurrent personal pick', async () => {
  let store = await open()
  const origin = 'cross-agent-worker-opt-in'
  const { sessionId } = await establishOwner(store, {
    options: { permissionMode: 'own' },
    permissionModeOrigin: origin
  })
  const released = await releaseWorker(store, sessionId)
  expect(released.permissionModeOrigin).toBe(origin)
  const request = reserveRequest({
    expectedFence: released.lease.runtimeFence,
    now: NOW + 2,
    spawnToken: 'spawn-b'
  })
  const { record } = await store.reserveOwner({
    ...request,
    handoffOperationId: request.operation.operationId
  })
  expect(record.permissionModeOrigin).toBe(origin)
  await store.settleFailedAcquisition({
    sessionId,
    fence: record.lease.runtimeFence,
    spawnToken: 'spawn-b',
    callerKey: request.operation.callerKey,
    operationId: request.operation.operationId,
    exitProof: 'processless',
    outcome: {
      status: 'failed',
      code: 'structured_agent_session_unsupported',
      message: 'unsupported',
      details: { reason: 'hostUnsupported' }
    },
    now: NOW + 3
  })
  await closeTestAgentSessionRecordStores()
  store = await open()
  const loaded = store.getRecord(sessionId)!
  expect(loaded).toMatchObject({
    permissionMode: 'own',
    permissionModeOrigin: origin,
    lease: { claimStatus: 'released' }
  })
  const identity = { sessionId, fence: loaded.lease.runtimeFence, now: NOW + 4 }
  const edited = await store.replaceSessionOptions({ ...identity, options: { model: 'test' } })
  expect(edited.permissionModeOrigin).toBe(origin)
  const downgrade = {
    ...identity,
    permissionMode: 'ask',
    expectedAtRest: true,
    expectedPermissionMode: 'own',
    expectedPermissionModeOrigin: origin,
    expectedUpdatedAt: edited.updatedAt
  } as const
  expect(
    (await store.replaceSessionOptions({ ...downgrade, expectedUpdatedAt: loaded.updatedAt }))
      .permissionMode
  ).toBe('own')
  await store.replaceSessionOptions({ ...identity, permissionMode: 'own' })
  const picked = await store.replaceSessionOptions(downgrade)
  expect(picked.permissionMode).toBe('own')
  expect(picked.permissionModeOrigin).toBeUndefined()
})

it.each(['own', 'full-access'] as const)('narrows %s during setup and save', async (choice) => {
  const store = await open()
  const workerPermissions = new WorkerPermissionCommitState()
  const current = {
    agentPermissionDefault: 'auto',
    agentPermissionOverrides: { claude: choice },
    agentWorkerHonorAgentPermission: { claude: true }
  } as const
  workerPermissions.confirm(current)
  const launch = await workerPermissionForLaunch(
    { workerPermissions, getSettings: () => current },
    { agent: 'codex', mode: 'auto' },
    'claude'
  )
  const { sessionId } = await establishOwner(store, {
    options: { permissionMode: launch.mode! },
    permissionModeOrigin: launch.permissionModeOrigin
  })
  const released = await releaseWorker(store, sessionId)
  const one = workerPermissions.gate.begin(new Set(['claude']))
  const save = store.replaceSessionOptions.bind(store)
  store.replaceSessionOptions = async (args) => {
    const saving = save(args)
    if ('permissionMode' in args && args.permissionMode === 'auto') {
      const later = workerPermissions.gate.begin(new Set(['claude']))
      expect((await saving).permissionMode).toBe('auto')
      workerPermissions.confirm({ ...current, agentPermissionOverrides: { claude: 'ask' } })
      later.release()
    }
    return saving
  }
  const checking = launch.revalidate!(store, sessionId, released.lease.runtimeFence)
  const two = workerPermissions.gate.begin(new Set(['claude']))
  one.release()
  await two.ready
  workerPermissions.confirm({ ...current, agentWorkerHonorAgentPermission: {} })
  two.release()
  await checking
  expect(store.getRecord(sessionId)?.permissionMode).toBe('ask')
})

it('rechecks transitive worker authority after setup without opting the child in', async () => {
  const store = await open()
  const workerPermissions = new WorkerPermissionCommitState()
  const current = {
    agentPermissionDefault: 'auto',
    agentPermissionOverrides: { antigravity: 'full-access', codex: 'own' },
    agentWorkerHonorAgentPermission: { antigravity: true }
  } as const
  workerPermissions.confirm(current)
  const settings = { workerPermissions, getSettings: () => current }
  const first = await workerPermissionForLaunch(
    settings,
    { agent: 'codex', mode: 'auto' },
    'antigravity'
  )
  expect(first.mode).toBe('full-access')
  const parent = { agent: 'antigravity', mode: first.mode!, origin: first.permissionModeOrigin }
  const child = await workerPermissionForLaunch(settings, parent, 'codex')
  expect(child.mode).toBe('own')
  expect(child.permissionModeOrigin).toBe('cross-agent-worker-opt-in')
  expect(
    (await workerPermissionForLaunch(settings, { agent: 'antigravity', mode: 'auto' }, 'codex'))
      .mode
  ).toBe('auto')
  const seeded = await workerPermissionForLaunch(settings, { ...parent, mode: 'own' }, 'codex')
  expect(seeded.mode).toBeUndefined()
  for (const [sessionId, launch] of [
    ['session-inherited', child],
    ['session-seeded', seeded]
  ] as const) {
    await establishOwner(store, {
      sessionId,
      provider: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
      options: { permissionMode: launch.mode ?? 'own' },
      permissionModeOrigin: launch.permissionModeOrigin
    })
    const released = await releaseWorker(store, sessionId)
    await launch.revalidate!(store, sessionId, released.lease.runtimeFence)
    expect(store.getRecord(sessionId)?.permissionMode).toBe('own')
    setAgentFullAccessPolicy(() => true)
    try {
      await launch.revalidate!(store, sessionId, released.lease.runtimeFence)
      expect(store.getRecord(sessionId)?.permissionMode).toBe('ask')
    } finally {
      setAgentFullAccessPolicy(() => false)
    }
  }
})
