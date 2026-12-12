import { describe, expect, it } from 'vitest'
import { decideAgentLaunchMode } from './agent-launch-mode'

describe('decideAgentLaunchMode', () => {
  it('refuses a chat the host can run but the client cannot show as a client limit with worker-start guidance', () => {
    let caught: unknown
    try {
      decideAgentLaunchMode({
        placement: { agent: 'antigravity', callerRendersStructured: false },
        settings: {},
        surface: 'chat'
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(Error)
    expect(caught).toMatchObject({ reason: 'client_cannot_render_chat' })
    const message = caught instanceof Error ? caught.message : ''
    expect(message).toContain('Start it in a terminal instead')
    expect(message).toContain('orca orchestration worker-start --on <server>')
    expect(message).toContain('supervised worker')
    expect(message).toContain('terminal worker')
    expect(message).not.toContain('managed chat')
  })
})
