import { afterEach, expect, it, vi } from 'vitest'
import { AgentCliUpdateCheckParams } from '../../shared/rpc-contract/host-management/agent-cli-update-params'

const { fetch, fetchClaudeChannelVersion } = vi.hoisted(() => ({
  fetch: vi.fn(),
  fetchClaudeChannelVersion: vi.fn()
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))
vi.mock('../claude/managed-runtime/claude-managed-runtime', () => ({
  fetchClaudeChannelVersion,
  CLAUDE_MANAGED_RUNTIME: { refreshPin: vi.fn(), pin: () => ({ version: '1.0.0' }) }
}))

import { latestAgentCliRelease } from './agent-cli-latest-release'

afterEach(() => vi.useRealTimers())

it('refreshes a missing release on explicit retry without removing passive backoff', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
  fetch.mockResolvedValueOnce(Response.json({ version: '2.0.0' }))
  const source = { kind: 'npm', package: '@github/copilot' } as const
  expect(await latestAgentCliRelease(source)).toBeNull()
  vi.setSystemTime(Date.now() + 2_000)
  expect(await latestAgentCliRelease(source)).toBeNull()
  expect(
    await Promise.all([latestAgentCliRelease(source, true), latestAgentCliRelease(source, true)])
  ).toEqual(['2.0.0', '2.0.0'])
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('uses the explicit Claude cask channel rather than the managed pin', async () => {
  fetchClaudeChannelVersion.mockResolvedValue('2.0.0')
  expect(await latestAgentCliRelease({ kind: 'claude', channel: 'latest' })).toBe('2.0.0')
  expect(fetchClaudeChannelVersion).toHaveBeenCalledWith('latest', expect.any(AbortSignal))
})

it('keeps supported verified agents when an additive check names a future CLI', () => {
  expect(AgentCliUpdateCheckParams.parse({ verify: ['claude', 'future-agent', 'codex'] })).toEqual({
    verify: ['claude', 'codex']
  })
})
