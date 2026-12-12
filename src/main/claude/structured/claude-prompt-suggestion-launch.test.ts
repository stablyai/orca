import { expect, it } from 'vitest'
import { ClaudeStructuredSessionAdapter } from './claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from './launch/claude-structured-launch-resolution'

it('enables suggestions only for a launch with a reader or a creator that just started it', async () => {
  const launched: (boolean | undefined)[] = []
  let now = 0
  const adapter = new ClaudeStructuredSessionAdapter({
    now: () => now,
    // The host's setting and the CLI version allow suggestions for every launch here.
    resolveLaunch: async ({ identity }) => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: {
        ...CLAUDE_STRUCTURED_BASE_OPTIONS,
        sessionId: identity.sessionId,
        promptSuggestions: true
      },
      cwd: '/tmp/claude-suggestion-launch',
      claudeConfigDir: '/tmp/claude-suggestion-launch-config',
      providerSessionId: identity.sessionId,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    openConnection: async (launch) => {
      launched.push(launch.options.promptSuggestions)
      throw new Error('the launch options are all this test reads')
    }
  })
  const launch = async (sessionId: string): Promise<boolean | undefined> => {
    await adapter
      .acquire({
        identity: {
          sessionId,
          workspaceId: 'workspace-1',
          hostId: 'local',
          agent: 'claude',
          providerHandle: null
        },
        fence: 1,
        spawnToken: `spawn-${launched.length}`
      })
      .catch(() => {})
    return launched.at(-1)
  }

  expect(await launch('unread')).toBeUndefined()

  adapter.promptSuggestionInterestChanged('read', true)
  expect(await launch('read')).toBe(true)
  adapter.promptSuggestionInterestChanged('read', false)
  expect(await launch('read')).toBeUndefined()

  adapter.promptSuggestionReaderExpected('created')
  expect(await launch('created')).toBe(true)
  now = 10 * 60_000
  expect(await launch('created')).toBeUndefined()
  expect(launched).toHaveLength(5)
})
