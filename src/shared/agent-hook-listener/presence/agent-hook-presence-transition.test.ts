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
  hookEventName?: string
  toolAgentId?: string
}): AgentHookEventPayload {
  return {
    paneKey: PANE_KEY,
    connectionId: null,
    payload: { agentType: 'claude', state: 'working', prompt: '' },
    ...(args.hookEventName ? { hookEventName: args.hookEventName } : {}),
    ...(args.toolAgentId ? { toolAgentId: args.toolAgentId } : {}),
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
  })

  it('keeps the previous owner session when a Claude child lifecycle hook reports another session', () => {
    const previous = previewHookPresence(
      claudeHook({ sessionId: 'lead-session' }),
      undefined
    ).transitioned!

    for (const child of [
      { hookEventName: 'SubagentStart', toolAgentId: 'child-1' },
      { hookEventName: 'SubagentStop', toolAgentId: 'child-1' },
      { hookEventName: 'StopFailure', toolAgentId: 'child-1' },
      { hookEventName: 'TeammateIdle' }
    ]) {
      const next = previewHookPresence(
        claudeHook({ sessionId: 'child-session', ...child }),
        previous
      ).transitioned!
      expect(next.agentPresence?.session).toBe('lead-session')
    }

    const lead = previewHookPresence(
      claudeHook({ sessionId: 'next-lead-session', hookEventName: 'StopFailure' }),
      previous
    ).transitioned!
    expect(lead.agentPresence?.session).toBe('next-lead-session')
  })

  it('keeps the previous owner session when a follow-up hook omits providerSession', () => {
    const previous = previewHookPresence(
      claudeHook({ sessionId: 'session-1' }),
      undefined
    ).transitioned!

    const next = previewHookPresence(claudeHook({}), previous).transitioned!

    expect(next.agentPresence?.session).toBe('session-1')
  })

  it('ignores a stale incoming agentPresence.session when providerSession is omitted', () => {
    const previous = previewHookPresence(
      claudeHook({ sessionId: 'session-2' }),
      undefined
    ).transitioned!

    const next = previewHookPresence(
      claudeHook({
        agentPresence: {
          agent: 'claude',
          process: OWNER_PROCESS,
          session: 'session-1',
          sessionOwner: true
        }
      }),
      previous
    ).transitioned!

    expect(next.agentPresence?.session).toBe('session-2')
  })

  it('keeps fallback while clearing suspended when the same Claude owner advances sessions', () => {
    const previous: AgentHookEventPayload = {
      ...claudeHook({ sessionId: 'session-1' }),
      agentPresence: {
        agent: 'claude',
        process: OWNER_PROCESS,
        session: 'session-1',
        sessionOwner: true,
        fallback: true,
        suspended: true
      }
    }

    const next = previewHookPresence(claudeHook({ sessionId: 'session-2' }), previous).transitioned!

    expect(next.agentPresence).toEqual({
      agent: 'claude',
      process: OWNER_PROCESS,
      session: 'session-2',
      sessionOwner: true,
      fallback: true
    })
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
