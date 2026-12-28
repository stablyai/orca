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

it('retires a side fork when the last teammate leaves during the owner close', async () => {
  const store = await open()
  const sessionId = '0dc3738f-c30b-4388-84df-9f686ca035ba'
  await establishOwner(store, {
    sessionId,
    forkedFrom: {
      sessionId: 'orca-side-v1-0dc3738f-c30b-4388-84df-9f686ca035ba',
      itemId: 'reply',
      childBoundary: { kind: 'start' },
      sideChat: 'open'
    }
  })
  await store.showSessionTabs([sessionId])
  const { retireCapturedStructuredSessionSurface } =
    await import('../lifecycle/structured-agent-session-close')
  let teammate = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test runs only the captured close against a real tab table.
  const host = { deps: { store }, tabs: store } as unknown as Parameters<
    typeof retireCapturedStructuredSessionSurface
  >[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supply just the other person's tab and an empty owner presentation.
  const runtime = {
    parts: {
      chats: {
        chatTabPeople: () => (teammate ? ['owner', 'mate'] : ['owner']),
        currentLocalStructuredSessionPresentation: () => null,
        removeCapturedStructuredSessionSavedTabs: () => {}
      }
    }
  } as unknown as Parameters<typeof retireCapturedStructuredSessionSurface>[3]
  const close = () =>
    retireCapturedStructuredSessionSurface(
      host,
      sessionId,
      {
        tableId: store.getSessionTabId(sessionId),
        presentation: { raw: null, saved: [] }
      },
      runtime,
      false,
      false,
      'user-close'
    )

  const first = close()
  teammate = true
  await first
  expect(store.isSessionTabVisible(sessionId)).toBe(false)
  expect(store.getRecord(sessionId)?.forkedFrom?.sideChat).toBe('open')
  await store.setSessionTabVisibility(sessionId, true)
  const closing = close()
  teammate = false
  expect(store.isSessionTabVisible(sessionId)).toBe(true)
  await closing
  expect(store.getRecord(sessionId)?.forkedFrom?.sideChat).toBe('closed')
  await store.showSessionTabs([sessionId])
  expect(store.listVisibleSessionIds()).toEqual([])
})

it('rejects stale tab restores after a user closes a side fork, even after restart', async () => {
  const store = await open()
  const side = '0dc3738f-c30b-4388-84df-9f686ca035ba'
  const regular = 'orca-side-v1-0dc3738f-c30b-4388-84df-9f686ca035ba'
  await establishOwner(store, {
    sessionId: side,
    forkedFrom: {
      sessionId: regular,
      itemId: 'reply',
      childBoundary: { kind: 'start' },
      sideChat: 'open'
    }
  })
  await establishOwner(store, { sessionId: regular })
  await store.showSessionTabs([side, regular])
  await expect(
    store.setSessionTabVisibility(side, false, undefined, {
      shouldCloseSideChat: () => true,
      check: () => {
        throw new Error('view changed')
      }
    })
  ).rejects.toThrow('view changed')
  expect(store.isSessionTabVisible(side)).toBe(true)
  expect(store.getRecord(side)?.forkedFrom?.sideChat).toBe('open')
  await store.setSessionTabVisibility(side, false)
  await store.setSessionTabVisibility(side, true)
  await store.setSessionTabVisibility(side, false, undefined, { shouldCloseSideChat: () => true })
  await store.setSessionTabVisibility(side, false, undefined, { shouldCloseSideChat: () => true })
  await store.setConversationName(side, 'Late conversation name')
  await store.setSessionTabVisibility(regular, false, undefined, {
    shouldCloseSideChat: () => true
  })
  await closeTestAgentSessionDatabase(directory)
  const restored = await open()
  await restored.showSessionTabs([side, regular])
  expect(restored.listVisibleSessionIds()).toEqual([regular])
  expect(restored.getRecord(side)?.forkedFrom?.sideChat).toBe('closed')
  await expect(restored.setSessionTabVisibility(side, true)).rejects.toMatchObject({
    refusal: { code: 'agent_session_identity_required' }
  })
})

describe('legacy persisted tab ids', () => {
  it('preserves existing chats stored under reserved draft tab ids while still refusing new ones', async () => {
    const initial = await open()
    await establishOwner(initial, { sessionId: 'session-legacy' })
    await establishOwner(initial, {
      sessionId: 'session-other',
      operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-other' }
    })
    await establishOwner(initial, {
      sessionId: 'session-web',
      operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-web' }
    })
    await closeTestAgentSessionDatabase(directory)

    // Pre-upgrade hosts admitted custom tab IDs such as `bot-group` before draft-namespace reservation.
    await withTestAgentSessionDatabase(directory, (db) => {
      db.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
        'session_tabs_recorded',
        '1'
      )
      db.prepare(
        'INSERT INTO agent_session_tabs (tab_id, session_id, position) VALUES (?, ?, ?)'
      ).run('bot-group', 'session-legacy', 0)
      db.prepare(
        'INSERT INTO agent_session_tabs (tab_id, session_id, position) VALUES (?, ?, ?)'
      ).run('web-terminal-stale', 'session-web', 1)
    })

    const upgraded = await open()
    expect(upgraded.listVisibleSessionIds()).toEqual(['session-legacy'])
    expect(upgraded.isSessionTabVisible('session-legacy')).toBe(true)
    expect(upgraded.isSessionTabRetired('session-legacy')).toBe(false)
    expect(upgraded.getSessionTabId('session-legacy')).toBe('bot-group')
    expect(upgraded.isSessionTabVisible('session-web')).toBe(false)

    // An unrelated tab write must preserve the legacy row instead of pruning it from SQLite.
    await upgraded.setSessionTabVisibility('session-other', true)
    await closeTestAgentSessionDatabase(directory)

    const reopened = await open()
    expect(reopened.listVisibleSessionIds()).toEqual(['session-legacy', 'session-other'])
    expect(reopened.getSessionTabId('session-legacy')).toBe('bot-group')

    // New chat admission still rejects reserved draft namespace IDs.
    await expect(
      reopened.reserveOwner(
        reserveRequest({
          sessionId: 'session-new-reserved',
          surfaceTabId: 'commit-message',
          operation: { callerKey: 'client-1', operationId: operationId(), fingerprint: 'fp-new' }
        })
      )
    ).rejects.toThrow('agent_session_operation_invalid')
  })
})
