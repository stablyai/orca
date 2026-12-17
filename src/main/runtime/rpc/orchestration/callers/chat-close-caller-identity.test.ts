// `orca chat close` refuses the caller's own chat only if the host verifies the session the CLI names.
import { describe, expect, it } from 'vitest'
import { needsOrchestrationCallerResolution } from './orchestration-session-caller'
import type { RpcRequest } from '../../core'

describe('chat close caller identity', () => {
  it('resolves the calling chat of an agent.closeChat request', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only the method and its evidence.
    const request = {
      id: 'r1',
      method: 'agent.closeChat',
      params: { ids: ['55555555-5555-4555-8555-555555555555'] },
      orchestrationCompatibilityEvidence: { agentSessionId: '55555555-5555-4555-8555-555555555555' }
    } as unknown as RpcRequest
    expect(needsOrchestrationCallerResolution(request, undefined)).toBe(true)
  })
})
