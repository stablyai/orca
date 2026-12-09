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

const NPM_CLAUDE = '/nvm/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe'
const NPM_TAGS: Record<string, string> = { stable: '2.1.332', latest: '2.1.337', next: '2.1.339' }

beforeEach(() => {
  vi.resetAllMocks()
  // Each case starts without the previous one's hourly answer.
  vi.resetModules()
  fetch.mockImplementation(async (url: string) => {
    const version = NPM_TAGS[url.split('/').at(-1) ?? '']
    return version
      ? new Response(JSON.stringify({ version }))
      : new Response('not found', { status: 404 })
  })
})

// `claude update` over an npm install installs npm's tag for the user's update channel.
describe('npm-installed Claude Code release', () => {
  it.each([
    ['latest', '2.1.337'],
    ['stable', '2.1.332']
  ])('follows the npm %s tag', async (channel, version) => {
    claudeUpdateChannel.mockResolvedValue(channel)
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')
    const { agentCliUpdateDefinition } = await import('./agent-cli-update-agents')

    const source = agentCliUpdateDefinition('claude').latest('2.1.332', NPM_CLAUDE)
    expect(await latestAgentCliRelease(source)).toBe(version)
    expect(refreshPin).not.toHaveBeenCalled()
  })
})
