import { describe, expect, it } from 'vitest'
import { decideAgentLaunchMode } from './agent-launch-mode'

describe('decideAgentLaunchMode', () => {
  it('refuses a chat the host can run but the client cannot show as a client limit, not a runtime one', () => {
    expect(() =>
      decideAgentLaunchMode({
        placement: { agent: 'antigravity', callerRendersStructured: false },
        settings: {},
        surface: 'chat'
      })
    ).toThrowError(expect.objectContaining({ reason: 'client_cannot_render_chat' }))
  })
})
