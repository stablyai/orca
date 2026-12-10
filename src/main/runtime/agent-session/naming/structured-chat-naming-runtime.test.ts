import { describe, expect, it, vi } from 'vitest'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { structuredChatNamingDeps } from './structured-chat-naming-runtime'

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: vi.fn()
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these record fields
const agyRecord = {
  sessionId: 'chat-1',
  provider: 'antigravity',
  accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' },
  location: { workspaceId: 'ws-1', wslDistro: null }
} as never

function agyNamingDeps(
  settings: { antigravityChatNaming?: boolean },
  generateText: (input: never) => Promise<string>
): ReturnType<typeof structuredChatNamingDeps> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only the adapter's generateText
  vi.mocked(getStructuredAgentSessionHost).mockReturnValue({
    deps: { adapter: { generateText } }
  } as never)
  return structuredChatNamingDeps(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these settings fall back to defaults
    () => ({ getSettings: () => settings }) as never,
    {
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveNamingEnvironment: async () => ({}),
      getAgentEnvResolvers: () => undefined,
      workerTaskTitle: () => null,
      retitleOpenTab: () => {}
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming only warns
    { warn: vi.fn() } as never
  )
}

describe('Antigravity chat naming consent', () => {
  it('runs agy only while the person has opted in', async () => {
    const generateText = vi.fn(async (_input: { shouldExecute?: () => boolean }) => 'Fix login')
    const settings: { antigravityChatNaming?: boolean } = {}
    const deps = agyNamingDeps(settings, generateText)

    expect(await deps.generate(agyRecord, 'the login button does nothing')).toBeNull()
    expect(generateText).not.toHaveBeenCalled()

    settings.antigravityChatNaming = true
    expect(await deps.generate(agyRecord, 'the login button does nothing')).toEqual({
      name: 'Fix login'
    })
    const { shouldExecute } = generateText.mock.calls[0]![0]
    expect(shouldExecute?.()).toBe(true)
    // Turning it off stops a run that hasn't sent its prompt yet.
    settings.antigravityChatNaming = false
    expect(shouldExecute?.()).toBe(false)
  })

  it('keeps a slash command in the first request from running in the naming turn', async () => {
    const generateText = vi.fn(async (_input: { prompt: string }) => 'Ship the release')
    const deps = agyNamingDeps({ antigravityChatNaming: true }, generateText)

    // A first request at the 4,000-character naming limit stays within it once its commands are
    // escaped, and the cut leaves no path ending as a command.
    const head = '/goal ship the release from /Users/me/app, then /compact '
    const tail = ' at /goal/'
    await deps.generate(agyRecord, head + 'x'.repeat(4000 - head.length - tail.length) + tail)
    const { prompt } = generateText.mock.calls[0]![0]
    const firstRequest = prompt.slice(
      prompt.indexOf('First request:\n') + 'First request:\n'.length,
      prompt.indexOf('\n\nThis is a naming-only task.')
    )
    expect(firstRequest.length).toBeLessThanOrEqual(4000)
    expect(firstRequest).toMatch(
      /^\/\u200bgoal ship the release from \/Users\/me\/app, then \/\u200bcompact x+ at \/\u200bgo$/
    )
  })
})
