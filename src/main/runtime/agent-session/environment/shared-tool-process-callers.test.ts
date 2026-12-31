import { describe, expect, it, onTestFinished } from 'vitest'
import { SharedToolProcessSession, sharedToolProcessCaller } from './shared-tool-process-callers'
import { pinProviderRelayFront } from '../../../provider-relay/provider-relay-front-pins'

const SEALED = {
  PATH: '/usr/bin',
  ORCA_AGENT_SESSION_ID: 'chat-a',
  ORCA_TERMINAL_HANDLE: 'structworker_a',
  ORCA_BOT_TOOLS_TOKEN: 'bot-a-secret',
  ORCA_STRUCTURED_SESSION: '1',
  ORCA_USER_DATA_PATH: '/orca-data',
  ORCA_CLI_COMMAND: '/orca-data/cli/bin/orca',
  ORCA_ENVIRONMENT: ''
}

function launched(
  sealed: Readonly<Record<string, string>> = SEALED,
  visualsPrompt?: string,
  envToDelete?: readonly string[]
) {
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
    visualsPrompt,
    envToDelete
  )!
  return { session, writes, withdrawn }
}

describe('SharedToolProcessSession', () => {
  it('unsets Infisical credentials for the connected session only in a shared gateway', async () => {
    const isolated = launched(SEALED, undefined, [
      'INFISICAL_TOKEN',
      'INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN'
    ])
    const other = launched()
    onTestFinished(() => {
      isolated.session.end()
      other.session.end()
    })
    await isolated.session.publishFor({ link: { handle: { nativeId: 'connected' } } })
    await other.session.publishFor({ link: { handle: { nativeId: 'unconnected' } } })
    expect(isolated.writes[0]).toMatchObject({
      INFISICAL_TOKEN: null,
      INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: null
    })
    expect(other.writes[0]).not.toHaveProperty('INFISICAL_TOKEN')
    expect(other.writes[0]).not.toHaveProperty('INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN')
  })

  it('gives tools only a token, which names its chat until the chat ends', async () => {
    const { session, writes, withdrawn } = launched()
    await session.publishFor({ link: { handle: { nativeId: 'hermes-1' } } })
    const tools = writes[0]
    // The shared process's own copy of any chat's identity is unset, and none reaches it.
    expect(tools).toMatchObject({
      ORCA_AGENT_SESSION_ID: null,
      ORCA_TERMINAL_HANDLE: null,
      ORCA_BOT_TOOLS_TOKEN: null,
      ORCA_STRUCTURED_SESSION: '1',
      ORCA_USER_DATA_PATH: '/orca-data',
      ORCA_CLI_COMMAND: '/orca-data/cli/bin/orca',
      ORCA_ENVIRONMENT: ''
    })
    expect(Object.values(tools)).not.toContain('bot-a-secret')
    expect(tools.PATH).toBeUndefined()
    const token = tools.ORCA_AGENT_SESSION_TOOL_TOKEN!
    expect(sharedToolProcessCaller(token)).toEqual({
      ORCA_AGENT_SESSION_ID: 'chat-a',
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
})
