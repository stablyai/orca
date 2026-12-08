import { beforeEach, describe, expect, it, vi } from 'vitest'

const { claudeUpdateChannel, fetch, refreshPin } = vi.hoisted(() => ({
  claudeUpdateChannel: vi.fn(),
  fetch: vi.fn(),
  refreshPin: vi.fn()
}))

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))
vi.mock('../claude/managed-runtime/claude-managed-runtime', () => ({
  claudeUpdateChannel,
  CLAUDE_MANAGED_RUNTIME: { refreshPin, pin: () => ({ version: '2.1.339' }) }
}))

import { latestAgentCliRelease } from './agent-cli-latest-release'

const NPM_TAGS: Record<string, string> = { stable: '2.1.332', latest: '2.1.337', next: '2.1.339' }

beforeEach(() => {
  vi.resetAllMocks()
  fetch.mockImplementation(async (url: string) => {
    const version = NPM_TAGS[url.split('/').at(-1) ?? '']
    return version
      ? new Response(JSON.stringify({ version }))
      : new Response('not found', { status: 404 })
  })
})

// Claude's own release can be ahead of npm's tag for the same channel, which an npm install can't reach.
describe('npm-installed Claude Code release', () => {
  it.each([
    ['latest', '2.1.337'],
    ['stable', '2.1.332']
  ])('reads the npm %s tag', async (channel, version) => {
    claudeUpdateChannel.mockResolvedValue(channel)

    expect(await latestAgentCliRelease({ kind: 'claude-npm' })).toBe(version)
    expect(fetch).toHaveBeenCalledWith(
      `https://registry.npmjs.org/@anthropic-ai%2fclaude-code/${channel}`,
      expect.anything()
    )
    expect(refreshPin).not.toHaveBeenCalled()
  })
})
