import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionOwnerProbe } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type {
  AgentSessionExecutionLocation,
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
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
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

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
    link: handleLink({ mintedAtFence: fence }),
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

  it('refuses a child that cannot echo the reserved spawn token', async () => {
    const store = await open()
    await store.reserveOwner(reserveRequest())
    await expect(
      store.commitProcessIdentity({
        sessionId: 'session-alpha',
        fence: 1,
        process: processIdentity({ spawnToken: 'spawn-other' }),
        now: NOW
      })
    ).rejects.toThrow('agent_session_ownership_unknown')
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

  it.each([
    [
      'provider',
      { provider: 'codex', accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' } }
    ],
    ['account', { accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-other' } }]
  ] as const)("refuses to change a session's pinned %s", async (_name, overrides) => {
    const store = await open()
    await establishOwner(store)
    await expect(
      store.reserveOwner(
        reserveRequest({
          ...overrides,
          expectedFence: 1,
          probe: { outcome: 'pid-absent' },
          operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-2' }
        })
      )
    ).rejects.toThrow('agent_session_conflict')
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
        conversations: []
      })
    ).toBe(true)
    expect(store.getRecord('session-alpha')).toBeNull()
    await closeTestAgentSessionDatabase(directory)
    const reopened = await open()

    await expect(reopened.reserveOwner(reserveRequest())).rejects.toThrow('agent_session_deleted')
    expect(reopened.getRecord('session-alpha')).toBeNull()
  })
})

describe('provider conversation title', () => {
  it('persists only for the active provider session and ignores stale writes after switch', async () => {
    const store = await open()
    await establishOwner(store)
    const put = (s: AgentSessionRecordStore, id: string, title: string, now: number, p?: string) =>
      s.updateRecord('session-alpha', {
        kind: 'provider-title',
        title: { providerSessionId: id, title },
        provider: p,
        now
      })
    await put(store, 'provider-session-1', '  Provider\nTitle  ', 1_000, 'claude')
    await put(store, 'other-session', 'Wrong Session', 1_500, 'claude')
    await put(store, 'provider-session-1', 'Wrong Provider', 1_750, 'codex')
    await put(store, 'x'.repeat(513), 'Oversized Id', 2_000)
    await closeTestAgentSessionDatabase(directory)
    const reopened = await open()
    expect(reopened.getRecord('session-alpha')?.providerConversationTitle).toEqual({
      providerSessionId: 'provider-session-1',
      title: 'Provider Title'
    })
    await reopened.reconcileOnRestart({
      probe: async () => ({ outcome: 'pid-absent' }),
      now: 2_500
    })
    await reopened.updateRecord('session-alpha', {
      kind: 'commit-provider-switch',
      commit: {
        provider: 'codex',
        accountHome: { variable: 'CODEX_HOME', path: '/codex' },
        now: 3_000
      }
    })
    await put(reopened, 'provider-session-1', 'Stale Title', 4_000, 'claude')
    expect(reopened.getRecord('session-alpha')?.providerConversationTitle).toBeUndefined()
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

  it('rebases pinned launchDirectory inside a relocated root without touching sibling prefixes or external paths', async () => {
    const db = await openTestAgentSessionDatabase(directory)
    const store = await open()
    const oldLocation: AgentSessionExecutionLocation = {
      ...NATIVE,
      workspaceId: 'repo-1::/projects/acme',
      workspaceKind: 'git-worktree'
    }
    const newLocation: AgentSessionExecutionLocation = {
      ...NATIVE,
      workspaceId: 'repo-1::/projects/acme-renamed',
      workspaceKind: 'git-worktree'
    }
    for (const [sessionId, launchDirectory] of [
      ['session-inside', '/projects/acme/packages/api'],
      ['session-sibling', '/projects/acme-2/sub'],
      ['session-outside', '/elsewhere/scratch']
    ] as const) {
      await store.reserveOwner(
        reserveRequest({
          sessionId,
          location: oldLocation,
          launchDirectory,
          spawnToken: `spawn-${sessionId}`,
          operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: sessionId }
        })
      )
      await db.openSession(
        {
          sessionId,
          workspaceId: oldLocation.workspaceId,
          hostId: 'local',
          agent: 'claude',
          providerHandle: null
        },
        NOW
      )
    }

    const updated = await store.rekeyWorkspaceLocations([
      {
        fromWorkspaceId: oldLocation.workspaceId,
        toWorkspaceId: newLocation.workspaceId,
        toWorkspaceKind: 'git-worktree',
        executionHostId: 'local',
        toWslDistro: null,
        rebaseLaunchDirectory: { fromRoot: '/projects/acme', toRoot: '/projects/acme-renamed' }
      }
    ])
    expect(updated.toSorted()).toEqual(['session-inside', 'session-outside', 'session-sibling'])
    expect(store.getRecord('session-inside')?.launchDirectory).toBe(
      '/projects/acme-renamed/packages/api'
    )
    expect(store.getRecord('session-sibling')?.launchDirectory).toBe('/projects/acme-2/sub')
    expect(store.getRecord('session-outside')?.launchDirectory).toBe('/elsewhere/scratch')

    await closeTestAgentSessionDatabase(directory)
    const reopened = await open()
    expect(reopened.getRecord('session-inside')?.location.workspaceId).toBe(newLocation.workspaceId)
    expect(reopened.getRecord('session-inside')?.launchDirectory).toBe(
      '/projects/acme-renamed/packages/api'
    )
    expect(reopened.getRecord('session-sibling')?.launchDirectory).toBe('/projects/acme-2/sub')
  })

  it('rebases launchDirectory for standalone folder workspaces even when workspaceId does not change', async () => {
    const db = await openTestAgentSessionDatabase(directory)
    const store = await open()
    const folderLocation: AgentSessionExecutionLocation = {
      ...NATIVE,
      workspaceId: 'folder:fw-1',
      workspaceKind: 'folder'
    }
    await store.reserveOwner(
      reserveRequest({
        sessionId: 'folder-chat-inside',
        location: folderLocation,
        launchDirectory: '/projects/docs/notes',
        spawnToken: 'spawn-folder-inside',
        operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'f-in' }
      })
    )
    await store.reserveOwner(
      reserveRequest({
        sessionId: 'folder-chat-outside',
        location: folderLocation,
        launchDirectory: '/other/place',
        spawnToken: 'spawn-folder-outside',
        operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'f-out' }
      })
    )
    await db.openSession(
      {
        sessionId: 'folder-chat-inside',
        workspaceId: 'folder:fw-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: null
      },
      NOW
    )

    const rekey = {
      fromWorkspaceId: 'folder:fw-1',
      toWorkspaceId: 'folder:fw-1',
      toWorkspaceKind: 'folder' as const,
      executionHostId: 'local' as const,
      toWslDistro: null,
      rebaseLaunchDirectory: { fromRoot: '/projects/docs', toRoot: '/projects/docs-v2' }
    }
    expect(await store.rekeyWorkspaceLocations([rekey])).toEqual(['folder-chat-inside'])
    expect(store.getRecord('folder-chat-inside')?.launchDirectory).toBe('/projects/docs-v2/notes')
    expect(store.getRecord('folder-chat-outside')?.launchDirectory).toBe('/other/place')
    expect(await store.rekeyWorkspaceLocations([rekey])).toEqual([])

    await closeTestAgentSessionDatabase(directory)
    const reopened = await open()
    expect(reopened.getRecord('folder-chat-inside')?.launchDirectory).toBe(
      '/projects/docs-v2/notes'
    )
    expect(reopened.getRecord('folder-chat-inside')?.location.workspaceId).toBe('folder:fw-1')
  })
})
