import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import { AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../shared/testing/operation-count.test-support'
import { runtimeCompatibilityChecks } from '../../../rpc/compatibility/runtime-compatibility-cache'
import { stubRuntimeEnvironmentBridge } from '../../../rpc/testing/runtime-environment-bridge-fixture'
import {
  agentProviderSessionForHostEnsure,
  restoreSourcePaneOptions
} from './agent-session-ensure-provider-session'

const ENV_ID = 'env-remote-ssh'

function stubStatusGet(io: ReturnType<typeof countIo>, capabilities: readonly string[]): void {
  const call = io.wrap('rpc', async (request: { method: string }) => {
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
}

// Guards #77918: optional resume-model/resume-effort probes must stay cached on older hosts instead of re-running status.get per pane.
describe('agentProviderSessionForHostEnsure capability probe caching (#77918)', () => {
  let io: ReturnType<typeof countIo>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T00:00:00Z'))
    io = countIo()
  })

  afterEach(() => {
    io.restore()
    runtimeCompatibilityChecks.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps older-host status.get count constant across N and 10N Antigravity pane resumes interleaved with restoreSourcePaneOptions', async () => {
    await expectIoAtScale(
      () => {
        runtimeCompatibilityChecks.clear()
        stubStatusGet(io, [AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY])
      },
      async (_state, panes) => {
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
      },
      { n: 10, ceiling: { fs: 0, rpc: 1, sql: 0 }, io }
    )
  })

  it('forwards model and effort on upgraded hosts in a single status.get probe', async () => {
    stubStatusGet(io, [
      AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY,
      AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY
    ])
    const before = io.read()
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
    expect(io.delta(before)).toEqual({ fs: 0, rpc: 1, sql: 0 })
  })
})
