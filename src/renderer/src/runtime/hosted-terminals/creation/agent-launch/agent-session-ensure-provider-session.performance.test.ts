import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import { AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { runtimeCompatibilityChecks } from '../../../rpc/compatibility/runtime-compatibility-cache'
import { stubRuntimeEnvironmentBridge } from '../../../rpc/testing/runtime-environment-bridge-fixture'
import {
  agentProviderSessionForHostEnsure,
  restoreSourcePaneOptions
} from './agent-session-ensure-provider-session'

const ENV_ID = 'env-remote-ssh'

function stubStatusGet(capabilities: readonly string[]) {
  const call = vi.fn(async (request: { method: string }) => {
    if (request.method === 'status.get') {
      return {
        ok: true,
        result: {
          runtimeId: 'rt-1',
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          capabilities: [...capabilities]
        }
      }
    }
    throw new Error(`Unexpected RPC method: ${request.method}`)
  })
  stubRuntimeEnvironmentBridge({ call })
  return call
}

afterEach(() => {
  runtimeCompatibilityChecks.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('agentProviderSessionForHostEnsure capability probe caching', () => {
  it.each([10, 100])(
    'keeps older-host status.get count constant across %i Antigravity pane resumes interleaved with restoreSourcePaneOptions',
    async (panes) => {
      const call = stubStatusGet([AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY])

      for (let i = 0; i < panes; i += 1) {
        const ensured = await agentProviderSessionForHostEnsure(ENV_ID, {
          key: 'conversation_id',
          id: `conv-${i}`,
          model: 'gemini-helium-low',
          effort: 'low',
          cwd: '/work'
        })
        expect(ensured).toEqual({ key: 'conversation_id', id: `conv-${i}` })
        const sourcePane = await restoreSourcePaneOptions(ENV_ID, `tab-${i}:leaf-${i}`)
        expect(sourcePane.restoreSourcePaneKey).toBeDefined()
      }

      // Cold miss probes status.get once; negative optional verdicts stay cached for the TTL.
      expect(call).toHaveBeenCalledTimes(1)
    }
  )

  it('forwards model and effort on upgraded hosts in a single status.get probe', async () => {
    const call = stubStatusGet([
      AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY,
      AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY
    ])
    const ensured = await agentProviderSessionForHostEnsure(ENV_ID, {
      key: 'conversation_id',
      id: 'conv-upgraded',
      model: 'gemini-helium-low',
      effort: 'low',
      cwd: '/work',
      permissionMode: 'bypassPermissions'
    })
    expect(ensured).toEqual({
      key: 'conversation_id',
      id: 'conv-upgraded',
      model: 'gemini-helium-low',
      effort: 'low'
    })
    expect(call).toHaveBeenCalledTimes(1)
  })
})
