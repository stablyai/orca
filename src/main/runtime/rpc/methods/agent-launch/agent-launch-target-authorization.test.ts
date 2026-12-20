import { describe, expect, it } from 'vitest'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { supportsAgentLaunch } from './agent-launch-target-authorization'

describe('supportsAgentLaunch', () => {
  it('returns true for Orca Web and false for clients without agent.launch.v2', () => {
    expect(
      supportsAgentLaunch({
        clientKind: 'runtime',
        clientCapabilities: [...WEB_RUNTIME_CLIENT_CAPABILITIES]
      })
    ).toBe(true)
    expect(
      supportsAgentLaunch({
        clientKind: 'runtime',
        clientCapabilities: []
      })
    ).toBe(false)
  })
})
