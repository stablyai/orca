import { describe, expect, it } from 'vitest'

import type { AgentHookEventPayload } from '../listener-event'
import { readAgentProcessPresence } from '../../agent-status/process/agent-process-presence'
import { previewHookPresence } from './agent-hook-presence-transition'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const OWNER_PROCESS = { pid: 4242, platform: 'darwin' as const, startTime: '1704067200123' }
const OTHER_PROCESS = { pid: 9999, platform: 'darwin' as const, startTime: '1704067299999' }

function claudeHook(args: {
  sessionId?: string
  process?: typeof OWNER_PROCESS
  agentPresence?: AgentHookEventPayload['agentPresence']
  continuesOwnerSession?: true
}): AgentHookEventPayload {
  return {
    paneKey: PANE_KEY,
    connectionId: null,
    payload: { agentType: 'claude', state: 'working', prompt: '' },
    ...(args.continuesOwnerSession ? { continuesOwnerSession: true as const } : {}),
    ...(args.sessionId ? { providerSession: { key: 'session_id', id: args.sessionId } } : {}),
    agentPresence: args.agentPresence ?? {
      agent: 'claude',
      process: args.process ?? OWNER_PROCESS,
      sessionOwner: true
    }
  }
}

describe('previewHookPresence owner session updates', () => {
  it('follows the relay owner session verdict on relayed process-bearing hooks', () => {
    const previous = previewHookPresence(
      { ...claudeHook({ sessionId: 'S1' }), connectionId: 'wsl:Ubuntu' },
      undefined
    ).transitioned!

    const nestedOverRelay = previewHookPresence(
      {
        ...claudeHook({
          sessionId: 'S-nested',
          agentPresence: {
            agent: 'claude',
            process: OWNER_PROCESS,
            session: 'S1',
            sessionOwner: true
          }
        }),
        connectionId: 'wsl:Ubuntu'
      },
      previous
    ).transitioned!
    expect(nestedOverRelay.agentPresence?.session).toBe('S1')

    const ownerSwitchOverRelay = previewHookPresence(
      {
        ...claudeHook({
          sessionId: 'S2',
          agentPresence: {
            agent: 'claude',
            process: OWNER_PROCESS,
            session: 'S2',
            sessionOwner: true
          }
        }),
        connectionId: 'wsl:Ubuntu'
      },
      previous
    ).transitioned!
    expect(ownerSwitchOverRelay.agentPresence?.session).toBe('S2')
  })

  it('advances a process-less Claude owner only when the continuation replaces the owner session', () => {
    const processless = (args: {
      sessionId?: string
      continuesOwnerSession?: true
      continuesFromSession?: string
      connectionId?: string | null
      agentPresence?: AgentHookEventPayload['agentPresence']
    }): AgentHookEventPayload => ({
      paneKey: PANE_KEY,
      connectionId: args.connectionId ?? null,
      payload: { agentType: 'claude', state: 'working', prompt: '' },
      ...(args.continuesOwnerSession ? { continuesOwnerSession: true as const } : {}),
      ...(args.continuesFromSession ? { continuesFromSession: args.continuesFromSession } : {}),
      ...(args.sessionId ? { providerSession: { key: 'session_id', id: args.sessionId } } : {}),
      ...(args.agentPresence ? { agentPresence: args.agentPresence } : {})
    })
    const previous = previewHookPresence(processless({ sessionId: 'S1' }), undefined).transitioned!
    expect(previous.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    const nonContinuation = previewHookPresence(
      processless({ sessionId: 'S-nested' }),
      previous
    ).transitioned!
    expect(nonContinuation.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    // A second Claude clearing its own non-owner session must not steal S1's ownership.
    const foreignClear = previewHookPresence(
      processless({ sessionId: 'S-nested-2', continuesOwnerSession: true }),
      nonContinuation
    ).transitioned!
    expect(foreignClear.agentPresence).toEqual({ agent: 'claude', session: 'S1' })
    expect(foreignClear).not.toHaveProperty('continuesOwnerSession')

    // Explicit continuesFromSession rejects a non-owner clear even when the last row showed S1.
    const foreignExplicitClear = previewHookPresence(
      processless({
        sessionId: 'S-nested-2',
        continuesOwnerSession: true,
        continuesFromSession: 'S-nested'
      }),
      previous
    ).transitioned!
    expect(foreignExplicitClear.agentPresence).toEqual({ agent: 'claude', session: 'S1' })
    expect(foreignExplicitClear).not.toHaveProperty('continuesFromSession')

    const continued = previewHookPresence(
      processless({ sessionId: 'S2', continuesOwnerSession: true, continuesFromSession: 'S1' }),
      previous
    ).transitioned!
    const clearedOwner = { agent: 'claude', session: 'S2', priorSessions: ['S1'] }
    expect(continued.agentPresence).toEqual(clearedOwner)
    expect(continued).not.toHaveProperty('continuesOwnerSession')
    expect(continued).not.toHaveProperty('continuesFromSession')

    const relayBase = previewHookPresence(
      processless({ sessionId: 'S1', connectionId: 'wsl:Ubuntu' }),
      undefined
    ).transitioned!
    const relayRestartedNested = previewHookPresence(
      processless({
        sessionId: 'S-nested',
        connectionId: 'wsl:Ubuntu',
        agentPresence: { agent: 'claude', session: 'S-nested' }
      }),
      relayBase
    ).transitioned!
    expect(relayRestartedNested.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    const relayForeignClear = previewHookPresence(
      processless({
        sessionId: 'S-nested-2',
        connectionId: 'wsl:Ubuntu',
        continuesOwnerSession: true,
        continuesFromSession: 'S-nested',
        agentPresence: { agent: 'claude', session: 'S-nested-2' }
      }),
      relayRestartedNested
    ).transitioned!
    expect(relayForeignClear.agentPresence).toEqual({ agent: 'claude', session: 'S1' })

    const relayContinued = previewHookPresence(
      processless({
        sessionId: 'S2',
        connectionId: 'wsl:Ubuntu',
        continuesOwnerSession: true,
        continuesFromSession: 'S1',
        agentPresence: { agent: 'claude', session: 'S2' }
      }),
      relayBase
    ).transitioned!
    expect(relayContinued.agentPresence).toEqual(clearedOwner)
    expect(relayContinued).not.toHaveProperty('continuesOwnerSession')
    expect(relayContinued).not.toHaveProperty('continuesFromSession')

    // An owner without a recorded session never matches an unknown replacedSession via undefined === undefined.
    const unsessionedOwner = previewHookPresence(processless({}), undefined).transitioned!
    expect(unsessionedOwner.agentPresence).toEqual({ agent: 'claude' })
    const clearOverUnsessioned = previewHookPresence(
      processless({ sessionId: 'SB2', continuesOwnerSession: true }),
      unsessionedOwner
    ).transitioned!
    expect(clearOverUnsessioned.agentPresence).toEqual({ agent: 'claude' })
  })

  it('discards invalid or ineligible owner history when decoding a saved or relayed presence', () => {
    const owner = {
      agent: 'claude',
      session: 'S3',
      priorSessions: ['S3', ' ', 42, 'S2', 'S2', 'x'.repeat(257), 'S1']
    }
    expect(readAgentProcessPresence(owner)).toEqual({
      agent: 'claude',
      session: 'S3',
      priorSessions: ['S2', 'S1']
    })
    for (const extra of [{ process: OWNER_PROCESS }, { ended: true }, { agent: 'codex' }]) {
      expect(readAgentProcessPresence({ ...owner, ...extra })).not.toHaveProperty('priorSessions')
    }
    const priorSessions = Array.from({ length: 40 }, (_, i) => `old-${i}`)
    const history = readAgentProcessPresence({ ...owner, priorSessions })?.priorSessions
    expect(history).toHaveLength(32)
    expect(history).toEqual(priorSessions.slice(0, 32))
  })

  it('does not let another process overwrite the owning Claude session', () => {
    const previous = previewHookPresence(
      claudeHook({ sessionId: 'session-1' }),
      undefined
    ).transitioned!

    const next = previewHookPresence(
      claudeHook({ sessionId: 'session-2', process: OTHER_PROCESS }),
      previous
    ).transitioned!

    expect(next.agentPresence?.process).toEqual(OWNER_PROCESS)
    expect(next.agentPresence?.session).toBe('session-1')
  })

  it.each([
    { agent: 'antigravity' as const, key: 'conversation_id' as const },
    { agent: 'hermes' as const, key: 'session_id' as const }
  ])('keeps the admitted root session for scoped-session agent $agent', ({ agent, key }) => {
    const previous: AgentHookEventPayload = {
      paneKey: PANE_KEY,
      connectionId: null,
      payload: { agentType: agent, state: 'working', prompt: '' },
      providerSession: { key, id: 'session-1' },
      agentPresence: {
        agent,
        process: OWNER_PROCESS,
        session: 'session-1',
        sessionOwner: true
      }
    }
    const incoming: AgentHookEventPayload = {
      paneKey: PANE_KEY,
      connectionId: null,
      payload: { agentType: agent, state: 'working', prompt: '' },
      providerSession: { key, id: 'session-2' },
      agentPresence: {
        agent,
        process: OWNER_PROCESS,
        sessionOwner: true
      }
    }

    const next = previewHookPresence(incoming, previous).transitioned!

    expect(next.agentPresence?.session).toBe('session-1')
  })
})
