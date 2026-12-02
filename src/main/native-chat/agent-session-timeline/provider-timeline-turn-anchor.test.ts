import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { endedProviderTimelineTurn } from './provider-timeline-settlement'
import { decideTurnEnd } from './provider-timeline-turn-decisions'
import { ProviderTimelineState } from './provider-timeline-state'
import { ProviderTimelineRows, providerKey } from './provider-timeline-rows'
import { createLegacyProviderTimelineIdentityScheme } from './provider-timeline-identity'
import { structuredAgentSessionForkBoundary } from '../agent-session-wire/acquisition/structured-agent-session-fork-boundary'
import { nativeCopyCoverage } from '../agent-session-journal/context-epochs/journal-history-origin'
import { SqlAgentSessionJournal } from '../agent-session-journal/journal-sql-store'
import {
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalSnapshot
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionExecutionLocation,
  type AgentSessionRecord
} from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isAgentSessionRefusalError } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { PI_RPC_AGENT } from '../../pi/rpc-agent-definition'

const tempCleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of tempCleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await closeTestAgentSessionRecordStores()
})

describe('turn anchor, checkpoint latest, and pi-entry copy coverage contracts', () => {
  it('propagates providerTurnId on turn settlement without altering rows when absent', () => {
    const running = {
      turnId: 'run:g:1',
      state: 'running' as const,
      userItemId: 'orca:u1',
      startedAt: 100
    }
    const withoutAnchor = endedProviderTimelineTurn(running, {
      state: 'completed',
      completedAt: 200,
      outcome: 'success'
    })
    expect('providerTurnId' in withoutAnchor).toBe(false)

    const withAnchor = endedProviderTimelineTurn(running, {
      state: 'completed',
      completedAt: 200,
      outcome: 'success',
      providerTurnId: 'leaf-1234'
    })
    expect(withAnchor.providerTurnId).toBe('leaf-1234')
  })

  it('forwards event.providerTurnId in decideTurnEnd settlement', () => {
    const state = new ProviderTimelineState()
    const rows = new ProviderTimelineRows({
      scheme: createLegacyProviderTimelineIdentityScheme({ agent: 'pi', sessionId: 'sess-1' }),
      generation: 'g1',
      namespace: 'sess-1'
    })
    const turn = rows.turn(providerKey('run:g1:1'))
    state.open = {
      ...turn,
      running: { turnId: turn.turnId, state: 'running', startedAt: 10 }
    }
    let serial = 0
    const decision = decideTurnEnd(
      {
        state,
        context: { rows, sessionId: 'sess-1', agent: 'pi', generation: 'g1' },
        serial: () => ++serial
      },
      {
        type: 'turn.end',
        at: 20,
        state: 'completed',
        outcome: 'success',
        providerTurnId: 'pi-leaf-42'
      }
    )
    const resolution = decision.settle?.resolution
    expect(resolution?.kind).toBe('timeline-settlement')
    if (resolution?.kind === 'timeline-settlement') {
      expect(resolution.ending?.end).toMatchObject({
        state: 'completed',
        completedAt: 20,
        outcome: 'success',
        providerTurnId: 'pi-leaf-42'
      })
    }
  })

  it('sets checkpoint.latest and forwards turn.providerTurnId in fork boundaries', () => {
    const turn1ItemId = 'pi:sess-1:t1'
    const turn2ItemId = 'pi:sess-1:t2'
    const snapshot: AgentJournalSnapshot = {
      sessionId: 'sess-1',
      cursor: { epoch: 'e1', sequence: 10 },
      submissions: [],
      items: [
        {
          itemId: turn1ItemId,
          revision: 1,
          sequence: 1,
          observedAt: 100,
          body: {
            kind: 'turn',
            turnId: 'run:g:1',
            state: 'completed',
            outcome: 'success',
            providerTurnId: 'leaf-turn-1'
          }
        },
        {
          itemId: 'pi:sess-1:m1',
          revision: 1,
          sequence: 2,
          observedAt: 101,
          turnScope: { kind: 'turn', turnItemId: turn1ItemId },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'first' }]
          }
        },
        {
          itemId: turn2ItemId,
          revision: 1,
          sequence: 3,
          observedAt: 200,
          body: {
            kind: 'turn',
            turnId: 'run:g:2',
            state: 'completed',
            outcome: 'success',
            providerTurnId: 'leaf-turn-2'
          }
        },
        {
          itemId: 'pi:sess-1:m2',
          revision: 1,
          sequence: 4,
          observedAt: 201,
          turnScope: { kind: 'turn', turnItemId: turn2ItemId },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'second' }]
          }
        }
      ]
    }
    const record: AgentSessionRecord = {
      schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
      sessionId: 'sess-1',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'ws-1',
        workspaceKind: 'git-worktree'
      },
      provider: 'pi',
      providerHandleChain: [],
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: '/tmp/pi' },
      lease: {
        sessionId: 'sess-1',
        runtimeKind: 'native',
        runtimeFence: 1,
        handoffStage: null,
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        handoffOperationId: null,
        claimKeyId: 'claim-1',
        claimStatus: 'released',
        unreconciled: false,
        deathEvidence: null
      },
      createdAt: 100,
      updatedAt: 201
    }

    const historical = structuredAgentSessionForkBoundary(
      snapshot,
      record,
      'pi:sess-1:m1',
      'checkpoint'
    )
    expect(historical?.latest).toBe(false)
    expect(historical?.unanchoredLatest).toBe(false)
    expect(historical?.checkpoint.latest).toBe(false)
    expect(historical?.checkpoint.turnId).toBe('leaf-turn-1')

    const latest = structuredAgentSessionForkBoundary(
      snapshot,
      record,
      'pi:sess-1:m2',
      'checkpoint'
    )
    expect(latest?.latest).toBe(true)
    expect(latest?.unanchoredLatest).toBe(false)
    expect(latest?.checkpoint.latest).toBe(true)
    expect(latest?.checkpoint.turnId).toBe('leaf-turn-2')

    const preUpgradeSnapshot: AgentJournalSnapshot = {
      ...snapshot,
      items: [
        {
          itemId: turn1ItemId,
          revision: 1,
          sequence: 1,
          observedAt: 100,
          body: {
            kind: 'turn',
            turnId: 'run:g:1',
            state: 'completed',
            outcome: 'success'
          }
        },
        snapshot.items[1]!
      ]
    }
    const unanchoredLatest = structuredAgentSessionForkBoundary(
      preUpgradeSnapshot,
      record,
      'pi:sess-1:m1',
      'checkpoint'
    )
    expect(unanchoredLatest?.latest).toBe(true)
    expect(unanchoredLatest?.unanchoredLatest).toBe(true)

    const importedLegacySnapshot: AgentJournalSnapshot = {
      ...snapshot,
      items: [
        {
          itemId: 'legacy:pi:%2Ftmp%2Fpi%2Fimported.jsonl:a1',
          revision: 1,
          sequence: 1,
          observedAt: 100,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'imported reply' }]
          }
        }
      ]
    }
    const importedLegacyLatest = structuredAgentSessionForkBoundary(
      importedLegacySnapshot,
      record,
      'legacy:pi:%2Ftmp%2Fpi%2Fimported.jsonl:a1',
      'checkpoint'
    )
    expect(importedLegacyLatest?.latest).toBe(true)
    expect(importedLegacyLatest?.unanchoredLatest).toBe(false)
  })

  it('rejects unanchored latest fork proofs when a newer turn arrives, while keeping anchored checkpoints valid', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-pi-fork-proof-'))
    const now = 1_800_000_000_000
    const store = await openTestAgentSessionRecordStore(dir)
    const database = await openTestAgentSessionDatabase(dir)
    const openJournals: SqlAgentSessionJournal[] = []
    tempCleanups.push(async () => {
      await Promise.allSettled(openJournals.map((j) => j.close()))
      // The open database holds SQLite handles, so Windows cannot remove the directory until it closes.
      await closeTestAgentSessionDatabase(dir)
      await rm(dir, { recursive: true, force: true })
    })

    const sessionId = 'pi-proof-source'
    const sessionFile = '/tmp/pi/source.jsonl'
    const providerHandle = {
      transport: 'jsonl-rpc' as const,
      agent: 'pi' as const,
      nativeId: sessionFile
    }
    const location: AgentSessionExecutionLocation = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'git-worktree'
    }
    const accountHome = agentSessionAccountHome(PI_RPC_AGENT, '/tmp/pi-home')
    const reserved = await store.reserveOwner({
      sessionId,
      location,
      provider: 'pi',
      accountHome,
      expectedFence: null,
      spawnToken: 'spawn-pi-1',
      claimKeyId: 'claim-1',
      handoffOperationId: null,
      probe: { outcome: 'reservation-unused' },
      operation: {
        callerKey: 'client-1',
        operationId: `${now}-${'1'.repeat(32)}`,
        fingerprint: 'fp-pi-1'
      },
      now
    })
    const fence = reserved.record.lease.runtimeFence
    await store.commitProcessIdentity({
      sessionId,
      fence,
      process: {
        hostId: 'local',
        pid: 4001,
        processStartTimeMs: now,
        spawnToken: 'spawn-pi-1'
      },
      now
    })
    const record = await store.proveOwner({
      sessionId,
      fence,
      link: {
        linkId: 'pi-1-source',
        handle: providerHandle,
        origin: 'created',
        mintedAtFence: fence,
        observedAt: now
      },
      now
    })

    const journal = await SqlAgentSessionJournal.open({
      database,
      identity: { sessionId, workspaceId: 'ws-1', hostId: 'local', agent: 'pi', providerHandle },
      now: () => now
    })
    openJournals.push(journal)

    const turn1 = await journal.appendItem(
      { provider: 'legacy', agent: 'pi', sessionId, recordId: 'turn-1' },
      {
        kind: 'turn',
        turnId: 'run:g:1',
        state: 'completed',
        outcome: 'success',
        providerTurnId: 'leaf-1'
      },
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const msg1 = await journal.appendItem(
      { provider: 'legacy', agent: 'pi', sessionId, recordId: 'msg-1' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'first' }] },
      { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn1.itemId } }
    )
    const turn2 = await journal.appendItem(
      { provider: 'legacy', agent: 'pi', sessionId, recordId: 'turn-2' },
      { kind: 'turn', turnId: 'run:g:2', state: 'completed', outcome: 'success' },
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const msg2 = await journal.appendItem(
      { provider: 'legacy', agent: 'pi', sessionId, recordId: 'msg-2' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'second' }] },
      { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn2.itemId } }
    )

    const anchoredRead = await journal.reads.forkBoundary(msg1.itemId, undefined, true)
    const anchoredBoundary = structuredAgentSessionForkBoundary(
      anchoredRead.snapshot,
      record,
      msg1.itemId,
      'checkpoint'
    )
    const unanchoredRead = await journal.reads.forkBoundary(msg2.itemId, undefined, true)
    const unanchoredBoundary = structuredAgentSessionForkBoundary(
      unanchoredRead.snapshot,
      record,
      msg2.itemId,
      'checkpoint'
    )
    expect(anchoredBoundary?.unanchoredLatest).toBe(false)
    expect(unanchoredBoundary?.unanchoredLatest).toBe(true)

    // A newer turn lands after admission and before fork commit.
    const turn3 = await journal.appendItem(
      { provider: 'legacy', agent: 'pi', sessionId, recordId: 'turn-3' },
      {
        kind: 'turn',
        turnId: 'run:g:3',
        state: 'completed',
        outcome: 'success',
        providerTurnId: 'leaf-3'
      },
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await journal.appendItem(
      { provider: 'legacy', agent: 'pi', sessionId, recordId: 'msg-3' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'third' }] },
      { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn3.itemId } }
    )

    const refusal = await database
      .prepareForkCopy({
        source: {
          sessionId,
          throughItemId: msg2.itemId,
          capability: 'checkpoint',
          requireLatest: true,
          retained: unanchoredBoundary!.retained,
          location,
          submissionsToken: unanchoredRead.submissionsToken
        }
      })
      .catch((caught: unknown) => caught)
    expect(isAgentSessionRefusalError(refusal)).toBe(true)
    if (isAgentSessionRefusalError(refusal)) {
      expect(refusal.refusal.code).toBe('agent_session_operation_invalid')
      expect(refusal.refusal.message).toMatch(/source context changed/i)
    }

    const anchoredCopy = await database.prepareForkCopy({
      source: {
        sessionId,
        throughItemId: msg1.itemId,
        capability: 'checkpoint',
        retained: anchoredBoundary!.retained,
        location,
        submissionsToken: anchoredRead.submissionsToken
      }
    })
    expect(anchoredCopy.input.source.throughItemId).toBe(msg1.itemId)
    await anchoredCopy.close()
  })

  it('recognizes pi-entry native copy coverage for the matching opaque handle', () => {
    const handle = { kind: 'opaque' as const, agent: 'pi', value: '/tmp/pi/child.jsonl' }
    const covered = nativeCopyCoverage(
      {
        providerHandle: handle,
        raw: {
          version: 1,
          kind: 'native_copy',
          providerHandle: handle,
          unit: 'pi-entry',
          agent: 'pi',
          ids: ['e1', 'e2']
        }
      },
      'pi',
      'pi-entry',
      handle
    )
    expect([...(covered ?? [])]).toEqual(['e1', 'e2'])
  })
})
