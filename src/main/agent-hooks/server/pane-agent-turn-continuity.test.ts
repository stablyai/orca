import { describe, expect, it } from 'vitest'

import { resumedAcceptedTurn } from './pane-agent-turn-continuity'
import type { EnrichedAgentHookEventPayload } from './server-types'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'

const TAB = '11111111-1111-4111-8111-111111111111'
const PANE = makePaneKey('tab-1', TAB)
const SESSION = '99999999-9999-4999-8999-999999999999'

function doneRow(
  agentType: AgentHookEventPayload['payload']['agentType'],
  overrides: Partial<AgentHookEventPayload> = {}
): EnrichedAgentHookEventPayload {
  return {
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    providerSession: { key: 'session_id', id: SESSION, transcriptPath: '/tmp/s.jsonl' },
    receivedAt: 1_000,
    stateStartedAt: 900,
    payload: { state: 'done', prompt: '', agentType, turnCompletedAt: 950 },
    ...overrides
  }
}

function boundaryIncoming(
  agentType: AgentHookEventPayload['payload']['agentType'],
  overrides: Partial<AgentHookEventPayload> = {}
): AgentHookEventPayload {
  return {
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    providerSession: { key: 'session_id', id: SESSION, transcriptPath: '/tmp/s.jsonl' },
    payload: { state: 'done', prompt: '', agentType, sessionBoundary: true },
    ...overrides
  }
}

describe('resumedAcceptedTurn', () => {
  // #45906: Pi's /reload restatement continues the pane's accepted completion instead of replacing it.
  it('continues a Pi done row when a same-session boundary restatement lands', () => {
    const previous = doneRow('pi')
    const resumed = resumedAcceptedTurn(previous, boundaryIncoming('pi'), 'hook')
    expect(resumed).not.toBeNull()
    expect(resumed?.payload.turnCompletedAt).toBe(950)
    expect(resumed?.payload.sessionBoundary).not.toBe(true)
  })

  // A Claude resume boundary already continued on main; the Pi change must not disturb it.
  it('continues a Claude done row on a resume boundary', () => {
    const resumed = resumedAcceptedTurn(doneRow('claude'), boundaryIncoming('claude'), 'hook')
    expect(resumed).not.toBeNull()
  })

  // Non-Pi agents keep their rules: a hook-origin boundary from Codex/Grok/Dsh is not a restatement.
  for (const agentType of ['codex', 'grok', 'dsh'] as const) {
    it(`does not continue a ${agentType} hook-origin boundary`, () => {
      expect(
        resumedAcceptedTurn(doneRow(agentType), boundaryIncoming(agentType), 'hook')
      ).toBeNull()
    })
  }

  // A same-terminal switch to another agent is a new owner, never a continuation.
  it('does not continue a row when the boundary names a different agent', () => {
    expect(resumedAcceptedTurn(doneRow('pi'), boundaryIncoming('claude'), 'hook')).toBeNull()
    expect(resumedAcceptedTurn(doneRow('claude'), boundaryIncoming('pi'), 'hook')).toBeNull()
  })

  // A launch placeholder is not an accepted verdict; the boundary must produce its own row.
  it('does not continue a providerSessionOnly placeholder row', () => {
    const previous = doneRow('pi', { providerSessionOnly: true })
    expect(resumedAcceptedTurn(previous, boundaryIncoming('pi'), 'hook')).toBeNull()
  })

  // A boundary naming a different conversation is a new session, not the same run restated.
  it('does not continue a Pi boundary for a different provider session', () => {
    const incoming = boundaryIncoming('pi', {
      providerSession: {
        key: 'session_id',
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        transcriptPath: '/tmp/other.jsonl'
      }
    })
    expect(resumedAcceptedTurn(doneRow('pi'), incoming, 'hook')).toBeNull()
  })

  // A boundary carrying its own turn end is that turn's completion, not a restatement of the old one.
  it('does not continue a boundary that stamps a newer turn end', () => {
    const incoming = boundaryIncoming('pi', {
      payload: {
        state: 'done',
        prompt: '',
        agentType: 'pi',
        sessionBoundary: true,
        turnCompletedAt: 1_200
      }
    })
    expect(resumedAcceptedTurn(doneRow('pi'), incoming, 'hook')).toBeNull()
  })
})
