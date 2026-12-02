import { describe, expect, it } from 'vitest'
import { endedProviderTimelineTurn } from './provider-timeline-settlement'
import { decideTurnEnd } from './provider-timeline-turn-decisions'
import { ProviderTimelineState } from './provider-timeline-state'
import { ProviderTimelineRows, providerKey } from './provider-timeline-rows'
import { createLegacyProviderTimelineIdentityScheme } from './provider-timeline-identity'
import { structuredAgentSessionForkBoundary } from '../agent-session-wire/acquisition/structured-agent-session-fork-boundary'
import { nativeCopyCoverage } from '../agent-session-journal/context-epochs/journal-history-origin'
import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../../shared/agent-session/lifecycle/agent-session-record'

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
    expect(historical?.checkpoint.latest).toBe(false)
    expect(historical?.checkpoint.turnId).toBe('leaf-turn-1')

    const latest = structuredAgentSessionForkBoundary(
      snapshot,
      record,
      'pi:sess-1:m2',
      'checkpoint'
    )
    expect(latest?.latest).toBe(true)
    expect(latest?.checkpoint.latest).toBe(true)
    expect(latest?.checkpoint.turnId).toBe('leaf-turn-2')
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
