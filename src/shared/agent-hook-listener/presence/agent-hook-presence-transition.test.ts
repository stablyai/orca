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
  it('advances a Claude owner presence session when the same process reports a new provider session', () => {
    const previous = previewHookPresence(
      claudeHook({ sessionId: 'session-1' }),
      undefined
    ).transitioned!
    expect(previous.agentPresence?.session).toBe('session-1')

    const next = previewHookPresence(claudeHook({ sessionId: 'session-2' }), previous).transitioned!

    expect(next.providerSession?.id).toBe('session-2')
    expect(next.agentPresence?.session).toBe('session-2')
    expect(next.agentPresence?.process).toEqual(OWNER_PROCESS)
    expect(next.agentPresence?.sessionOwner).toBe(true)

    const withoutSession = previewHookPresence(claudeHook({}), next).transitioned!
    expect(withoutSession.agentPresence?.session).toBe('session-2')
  })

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
    expect(continued.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })
    expect(continued).not.toHaveProperty('continuesOwnerSession')
    expect(continued).not.toHaveProperty('continuesFromSession')

    // A subagent or teammate event from a prior owned session must never rotate ownership back.
    const subagentReturn = previewHookPresence(
      {
        ...processless({ sessionId: 'S1' }),
        hookEventName: 'SubagentStop',
        toolAgentId: 'sub-1'
      },
      continued
    )
    expect(subagentReturn.transitioned?.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })
    expect(subagentReturn.owner).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })

    // Returning with an unverified process (rootVerdict = 'unknown') rotates the process-less
    // owner back to S1 without adopting the unproved process or fallback flag.
    const unknownVerdictReturn = previewHookPresence(
      {
        ...processless({
          sessionId: 'S1',
          agentPresence: { agent: 'claude', process: OWNER_PROCESS, sessionOwner: true }
        }),
        hookEventName: 'PostToolUse'
      },
      continued,
      true,
      false,
      'unknown'
    )
    expect(unknownVerdictReturn.transitioned?.agentPresence).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })
    expect(unknownVerdictReturn.owner).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })

    // A restarted relay forwarding a fallback process for prior owner S1 rotates desktop's
    // process-less owner to S1 without adopting the unproved fallback process.
    const restartedRelayFallbackReturn = previewHookPresence(
      {
        ...processless({
          sessionId: 'S1',
          connectionId: 'wsl:Ubuntu',
          agentPresence: {
            agent: 'claude',
            process: OWNER_PROCESS,
            session: 'S1',
            fallback: true
          }
        }),
        hookEventName: 'PostToolUse'
      },
      { ...continued, connectionId: 'wsl:Ubuntu' }
    )
    expect(restartedRelayFallbackReturn.transitioned?.agentPresence).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })
    expect(restartedRelayFallbackReturn.owner).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })

    // Returning to an earlier owned session rotates it back to current while retaining S2.
    const returnedToS1 = previewHookPresence(processless({ sessionId: 'S1' }), continued)
    expect(returnedToS1.transitioned?.agentPresence).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })
    expect(returnedToS1.owner).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })

    // A follow-up /clear from S1 extends the lineage while keeping both S1 and S2 owned.
    const clearedFromS1 = previewHookPresence(
      processless({ sessionId: 'S3', continuesOwnerSession: true, continuesFromSession: 'S1' }),
      returnedToS1.transitioned
    ).transitioned!
    expect(clearedFromS1.agentPresence).toEqual({
      agent: 'claude',
      session: 'S3',
      priorSessions: ['S2', 'S1']
    })

    // An unrelated session never rotates or enters priorSessions.
    const foreignReturn = previewHookPresence(
      processless({ sessionId: 'S-foreign' }),
      returnedToS1.transitioned
    )
    expect(foreignReturn.transitioned?.agentPresence).toEqual({
      agent: 'claude',
      session: 'S1',
      priorSessions: ['S2']
    })

    const relayBase = previewHookPresence(
      processless({ sessionId: 'S1', connectionId: 'wsl:Ubuntu' }),
      undefined
    ).transitioned!
    const relayRestartedNested = previewHookPresence(
      processless({
        sessionId: 'S-nested',
        connectionId: 'wsl:Ubuntu',
        agentPresence: { agent: 'claude', session: 'S-nested', priorSessions: ['S1'] }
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
    expect(relayContinued.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })
    expect(relayContinued).not.toHaveProperty('continuesOwnerSession')
    expect(relayContinued).not.toHaveProperty('continuesFromSession')

    // Empty-pane initial owner creation never adopts claimed priorSessions from an envelope.
    const emptyPaneClaim = previewHookPresence(
      processless({
        sessionId: 'S2',
        connectionId: 'wsl:Ubuntu',
        agentPresence: { agent: 'claude', session: 'S2', priorSessions: ['S-foreign'] }
      }),
      undefined
    ).transitioned!
    expect(emptyPaneClaim.agentPresence).toEqual({ agent: 'claude', session: 'S2' })

    // An owner without a recorded session never matches an unknown replacedSession via undefined === undefined.
    const unsessionedOwner = previewHookPresence(processless({}), undefined).transitioned!
    expect(unsessionedOwner.agentPresence).toEqual({ agent: 'claude' })
    const clearOverUnsessioned = previewHookPresence(
      processless({ sessionId: 'SB2', continuesOwnerSession: true }),
      unsessionedOwner
    ).transitioned!
    expect(clearOverUnsessioned.agentPresence).toEqual({ agent: 'claude' })
  })

  it('ignores continuesOwnerSession when the owner already records a process', () => {
    const previous = previewHookPresence(claudeHook({ sessionId: 'S1' }), undefined).transitioned!

    const next = previewHookPresence(
      {
        paneKey: PANE_KEY,
        connectionId: null,
        payload: { agentType: 'claude', state: 'working', prompt: '' },
        providerSession: { key: 'session_id', id: 'S2' },
        continuesOwnerSession: true
      },
      previous
    ).transitioned!

    expect(next.agentPresence).toEqual(previous.agentPresence)
    expect(next).not.toHaveProperty('continuesOwnerSession')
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

  it('validates and bounds priorSessions in readAgentProcessPresence', () => {
    // Default (untrusted remote wire) strips priorSessions unless explicitly opted in for local persistence.
    expect(
      readAgentProcessPresence({
        agent: 'claude',
        session: 'S2',
        priorSessions: ['S1']
      })
    ).toEqual({
      agent: 'claude',
      session: 'S2'
    })

    expect(
      readAgentProcessPresence(
        {
          agent: 'claude',
          session: 'S2',
          priorSessions: ['S1', 'S2', '', 42, 'S1', 'x'.repeat(257), 'S0']
        },
        { allowPriorSessions: true }
      )
    ).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1', 'S0']
    })

    // Process-bearing and scoped-session owners never retain priorSessions.
    expect(
      readAgentProcessPresence(
        {
          agent: 'claude',
          process: OWNER_PROCESS,
          session: 'S2',
          priorSessions: ['S1']
        },
        { allowPriorSessions: true }
      )
    ).toEqual({
      agent: 'claude',
      process: OWNER_PROCESS,
      session: 'S2'
    })
    expect(
      readAgentProcessPresence(
        {
          agent: 'hermes',
          session: 'S2',
          priorSessions: ['S1']
        },
        { allowPriorSessions: true }
      )
    ).toEqual({
      agent: 'hermes',
      session: 'S2'
    })
    expect(
      readAgentProcessPresence(
        {
          agent: 'claude',
          session: '',
          priorSessions: ['S1']
        },
        { allowPriorSessions: true }
      )
    ).toEqual({
      agent: 'claude'
    })

    const many = Array.from({ length: 20 }, (_, index) => `S-${index + 1}`)
    expect(
      readAgentProcessPresence(
        {
          agent: 'claude',
          session: 'S-current',
          priorSessions: many
        },
        { allowPriorSessions: true }
      )?.priorSessions
    ).toEqual(many.slice(-16))
  })
})
