import { describe, expect, it, onTestFinished } from 'vitest'
import {
  deriveAgentSessionCallerToken,
  verifyAgentSessionCallerToken
} from './session-caller-token'
import {
  SharedToolProcessSession,
  forgetKeptSharedToolChat,
  restoreKeptSharedToolCaller,
  sharedToolProcessCaller
} from './shared-tool-process-callers'
import { pinProviderRelayFront } from '../../../provider-relay/provider-relay-front-pins'

const SEALED = {
  PATH: '/usr/bin',
  ORCA_AGENT_SESSION_ID: 'chat-a',
  ORCA_AGENT_SESSION_CALLER_TOKEN: 'caller-a-secret',
  ORCA_TERMINAL_HANDLE: 'structworker_a',
  ORCA_BOT_TOOLS_TOKEN: 'bot-a-secret',
  ORCA_STRUCTURED_SESSION: '1',
  ORCA_USER_DATA_PATH: '/orca-data',
  ORCA_CLI_COMMAND: '/orca-data/cli/bin/orca',
  ORCA_ENVIRONMENT: ''
}

function launched(sealed: Readonly<Record<string, string>> = SEALED, visualsPrompt?: string) {
  const writes: Record<string, string | null>[] = []
  const withdrawn: string[] = []
  const session = SharedToolProcessSession.forLaunch(
    {
      sharedToolProcess: {
        publishSessionEnv: async ({ providerSessionId, values }) => {
          writes.push({ ...values })
          return async () => {
            withdrawn.push(providerSessionId)
          }
        }
      }
    },
    sealed,
    undefined,
    visualsPrompt
  )!
  return { session, writes, withdrawn }
}

describe('SharedToolProcessSession', () => {
  it('gives tools only a token, which names its chat until the chat ends', async () => {
    const { session, writes, withdrawn } = launched()
    await session.publishFor({ link: { handle: { nativeId: 'hermes-1' } } })
    const tools = writes[0]
    // The shared process's own copy of any chat's identity is unset, and none reaches it.
    expect(tools).toMatchObject({
      ORCA_AGENT_SESSION_ID: null,
      ORCA_AGENT_SESSION_CALLER_TOKEN: null,
      ORCA_TERMINAL_HANDLE: null,
      ORCA_BOT_TOOLS_TOKEN: null,
      ORCA_STRUCTURED_SESSION: '1',
      ORCA_USER_DATA_PATH: '/orca-data',
      ORCA_CLI_COMMAND: '/orca-data/cli/bin/orca',
      ORCA_ENVIRONMENT: ''
    })
    expect(Object.values(tools)).not.toContain('bot-a-secret')
    expect(Object.values(tools)).not.toContain('caller-a-secret')
    expect(tools.PATH).toBeUndefined()
    const token = tools.ORCA_AGENT_SESSION_TOOL_TOKEN!
    expect(sharedToolProcessCaller(token)).toEqual({
      ORCA_AGENT_SESSION_ID: 'chat-a',
      ORCA_AGENT_SESSION_CALLER_TOKEN: 'caller-a-secret',
      ORCA_TERMINAL_HANDLE: 'structworker_a',
      ORCA_BOT_TOOLS_TOKEN: 'bot-a-secret'
    })
    expect(sharedToolProcessCaller(`${token}x`)).toBeNull()

    session.end()
    expect(sharedToolProcessCaller(token)).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(withdrawn).toEqual(['hermes-1'])
  })

  it('withdraws a publish that lands after the chat ended', async () => {
    const { session, withdrawn } = launched()
    const publish = session.publishFor({ link: { handle: { nativeId: 'hermes-1' } } })
    session.end()
    await publish
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(withdrawn).toEqual(['hermes-1'])
  })

  it('keeps an earlier overlapping launch caller until that launch ends', async () => {
    const firstSealed = { ...SEALED, ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-1' }
    const secondSealed = { ...SEALED, ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-2' }
    const first = launched(firstSealed)
    const second = launched(secondSealed)
    await first.session.publishFor({ link: { handle: { nativeId: 'first' } } })
    await second.session.publishFor({ link: { handle: { nativeId: 'second' } } })
    // A real spawn consumes both pins. This fixture stops before the spawn.
    onTestFinished(() => pinProviderRelayFront(SEALED.ORCA_AGENT_SESSION_ID, null))
    pinProviderRelayFront({ chatKey: 'chat-a', spawnToken: 'spawn-1' }, 'daemon-a')
    expect(first.session.keepWith('chat-a', 'owner')).toBe(true)
    first.session.started()
    pinProviderRelayFront({ chatKey: 'chat-a', spawnToken: 'spawn-2' }, 'daemon-b')
    expect(second.session.keepWith('chat-a', 'owner')).toBe(true)
    second.session.started()
    const firstToken = first.writes[0].ORCA_AGENT_SESSION_TOOL_TOKEN!
    expect(sharedToolProcessCaller(firstToken)).toMatchObject({
      ORCA_AGENT_SESSION_ID: 'chat-a'
    })
    first.session.end()
    expect(sharedToolProcessCaller(firstToken)).toBeNull()
    second.session.end()
  })

  it('publishes per-session ORCA_CHAT_SCRATCH_DIR and visuals prompt, or null when visuals are off', async () => {
    const sealedWithVisuals = { ...SEALED, ORCA_CHAT_SCRATCH_DIR: '/orca-data/chat-scratch/abc' }
    const { session, writes } = launched(sealedWithVisuals, '## Inline visuals\nRead SKILL.md')
    await session.publishFor({ link: { handle: { nativeId: 'hermes-visuals' } } })
    expect(writes[0]).toMatchObject({
      ORCA_CHAT_SCRATCH_DIR: '/orca-data/chat-scratch/abc',
      orcaVisualsPrompt: '## Inline visuals\nRead SKILL.md'
    })
    session.end()

    const { session: noVisuals, writes: noVisualsWrites } = launched(SEALED)
    await noVisuals.publishFor({ link: { handle: { nativeId: 'hermes-no-visuals' } } })
    expect(noVisualsWrites[0].ORCA_CHAT_SCRATCH_DIR).toBeNull()
    expect(noVisualsWrites[0].orcaVisualsPrompt).toBeUndefined()
    noVisuals.end()
  })

  it('refreshes only ORCA_AGENT_SESSION_CALLER_TOKEN on reattach when the session ID matches', () => {
    const keptToken = 'kept-tool-token'
    const chatKey = 'chat-reattach'
    const staleToken = 'stale-token-from-prior-runtime'
    const freshToken = deriveAgentSessionCallerToken('chat-a', 'spawn-reattach')
    const spec = { sharedToolProcess: { publishSessionEnv: async () => async () => {} } }
    restoreKeptSharedToolCaller(chatKey, {
      owner: 'owner-a',
      token: keptToken,
      caller: {
        ORCA_AGENT_SESSION_ID: 'chat-a',
        ORCA_AGENT_SESSION_CALLER_TOKEN: staleToken,
        ORCA_TERMINAL_HANDLE: 'structworker_a',
        ORCA_BOT_TOOLS_TOKEN: 'bot-a-secret'
      }
    })
    expect(
      verifyAgentSessionCallerToken(
        'chat-a',
        'spawn-reattach',
        sharedToolProcessCaller(keptToken)?.ORCA_AGENT_SESSION_CALLER_TOKEN
      )
    ).toBe(false)

    const mismatched = SharedToolProcessSession.reattached(
      spec,
      {
        ...SEALED,
        ORCA_AGENT_SESSION_ID: 'chat-other',
        ORCA_AGENT_SESSION_CALLER_TOKEN: deriveAgentSessionCallerToken('chat-other', 'spawn-other')
      },
      chatKey
    )!
    expect(sharedToolProcessCaller(keptToken)?.ORCA_AGENT_SESSION_CALLER_TOKEN).toBe(staleToken)

    const matched = SharedToolProcessSession.reattached(
      spec,
      { ...SEALED, ORCA_AGENT_SESSION_CALLER_TOKEN: freshToken },
      chatKey
    )!
    expect(sharedToolProcessCaller(keptToken)).toEqual({
      ORCA_AGENT_SESSION_ID: 'chat-a',
      ORCA_AGENT_SESSION_CALLER_TOKEN: freshToken,
      ORCA_TERMINAL_HANDLE: 'structworker_a',
      ORCA_BOT_TOOLS_TOKEN: 'bot-a-secret'
    })
    expect(
      verifyAgentSessionCallerToken(
        'chat-a',
        'spawn-reattach',
        sharedToolProcessCaller(keptToken)?.ORCA_AGENT_SESSION_CALLER_TOKEN
      )
    ).toBe(true)

    mismatched.end()
    matched.end()
    forgetKeptSharedToolChat(chatKey)
  })
})
