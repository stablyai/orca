import { describe, expect, it } from 'vitest'

import type { AgentHookEventPayload } from '../listener-event'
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

  it('advances a process-less Claude owner only on an explicit continuation', () => {
    const processless = (args: {
      sessionId?: string
      continuesOwnerSession?: true
      connectionId?: string | null
      agentPresence?: AgentHookEventPayload['agentPresence']
    }): AgentHookEventPayload => ({
      paneKey: PANE_KEY,
      connectionId: args.connectionId ?? null,
      payload: { agentType: 'claude', state: 'working', prompt: '' },
      ...(args.continuesOwnerSession ? { continuesOwnerSession: true as const } : {}),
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

    const continued = previewHookPresence(
      processless({ sessionId: 'S2', continuesOwnerSession: true }),
      previous
    ).transitioned!
    expect(continued.agentPresence).toEqual({ agent: 'claude', session: 'S2' })
    expect(continued).not.toHaveProperty('continuesOwnerSession')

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

    const relayContinued = previewHookPresence(
      processless({
        sessionId: 'S2',
        connectionId: 'wsl:Ubuntu',
        continuesOwnerSession: true,
        agentPresence: { agent: 'claude', session: 'S2' }
      }),
      relayBase
    ).transitioned!
    expect(relayContinued.agentPresence).toEqual({ agent: 'claude', session: 'S2' })
    expect(relayContinued).not.toHaveProperty('continuesOwnerSession')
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
})
