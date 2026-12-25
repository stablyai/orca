import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearHostQuitPending } from '../../../startup/quit/host-shutdown-state'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import {
  setCodexServerLaunchTelemetry,
  setCodexServerStartedTelemetry,
  setCodexSharedServerProblemTelemetry
} from '../codex-server-launch-telemetry'
import { chat, fakeCodex, launch } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
  clearHostQuitPending()
  installProviderRelayRoute(null)
  setCodexServerLaunchTelemetry(undefined)
  setCodexServerStartedTelemetry(undefined)
  setCodexSharedServerProblemTelemetry(undefined)
})

describe('shared Codex server isolation and telemetry', () => {
  it('never shares a server across different OPENAI_API_KEY values for the same home and binary', async () => {
    const { servers, pool } = fakeCodex()
    const base = launch('/home/a/.codex')
    await pool.open(
      { ...base, env: { ...base.env, OPENAI_API_KEY: 'sk-test-a' } },
      chat().handlers,
      { sessionId: 'api-a', skillRoots: [] }
    )
    await pool.open(
      { ...base, env: { ...base.env, OPENAI_API_KEY: 'sk-test-b' } },
      chat().handlers,
      { sessionId: 'api-b', skillRoots: [] }
    )
    expect(servers).toHaveLength(2)
  })
})
