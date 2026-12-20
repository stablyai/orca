import { describe, expect, it } from 'vitest'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { readsAgentLaunchTabClosed, readsUnconfirmedLaunchPrompt } from './agent-launch-replay'

describe('agent launch result capabilities for Orca Web', () => {
  it('reads tab-closed and unconfirmed-prompt outcomes for Orca Web and not older clients', () => {
    const web = {
      clientKind: 'runtime' as const,
      clientCapabilities: [...WEB_RUNTIME_CLIENT_CAPABILITIES]
    }
    const older = {
      clientKind: 'runtime' as const,
      clientCapabilities: []
    }

    expect(readsAgentLaunchTabClosed(web)).toBe(true)
    expect(readsUnconfirmedLaunchPrompt(web)).toBe(true)
    expect(readsAgentLaunchTabClosed(older)).toBe(false)
    expect(readsUnconfirmedLaunchPrompt(older)).toBe(false)
  })
})
