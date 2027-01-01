import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  checkSharedToolProcessCaller,
  SharedToolProcessSession,
  sharedToolProcessCaller
} from './shared-tool-process-callers'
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

  it('refreshes the host-bound caller check after an authoritative host change and fails closed while unknown', async () => {
    const writes: Record<string, string | null>[] = []
    let hostPid = 101
    let refuse = false
    const bindCaller = vi.fn(async () => {
      if (refuse) {
        throw new Error('host pid unavailable')
      }
      const expected = hostPid
      return async (callerPid: number) => callerPid === expected
    })
    const session = SharedToolProcessSession.forLaunch(
      {
        sharedToolProcess: {
          bindCaller,
          publishSessionEnv: async ({ values }) => {
            writes.push({ ...values })
            return async () => undefined
          }
        }
      },
      SEALED
    )!
    onTestFinished(() => session.end())
    await session.publishFor({ link: { handle: { nativeId: 'gjc-1' } } }, async () => ({}))
    const token = writes[0].ORCA_AGENT_SESSION_TOOL_TOKEN!
    expect(await checkSharedToolProcessCaller(token, 101)).toMatchObject({
      ORCA_AGENT_SESSION_ID: 'chat-a'
    })
    expect(await checkSharedToolProcessCaller(token, 202)).toBeNull()

    hostPid = 202
    await session.rebindCaller()
    expect(await checkSharedToolProcessCaller(token, 101)).toBeNull()
    expect(await checkSharedToolProcessCaller(token, 202)).toMatchObject({
      ORCA_AGENT_SESSION_ID: 'chat-a'
    })

    session.invalidateCallerBinding()
    expect(await checkSharedToolProcessCaller(token, 202)).toBeNull()
    expect(await checkSharedToolProcessCaller(token, undefined)).toBeNull()

    refuse = true
    await expect(session.rebindCaller()).rejects.toThrow('host pid unavailable')
    expect(await checkSharedToolProcessCaller(token, 202)).toBeNull()
    refuse = false
    await session.rebindCaller()
    expect(await checkSharedToolProcessCaller(token, 202)).toMatchObject({
      ORCA_AGENT_SESSION_ID: 'chat-a'
    })
  })

  it('rejects a caller check that was replaced while its check was awaiting', async () => {
    const started = Promise.withResolvers<void>()
    const decision = Promise.withResolvers<boolean>()
    const writes: Record<string, string | null>[] = []
    const session = SharedToolProcessSession.forLaunch(
      {
        sharedToolProcess: {
          bindCaller: async () => async () => {
            started.resolve()
            return decision.promise
          },
          publishSessionEnv: async ({ values }) => {
            writes.push({ ...values })
            return async () => undefined
          }
        }
      },
      SEALED
    )!
    onTestFinished(() => session.end())
    await session.publishFor({ link: { handle: { nativeId: 'gjc-overlap' } } }, async () => ({}))
    const token = writes[0].ORCA_AGENT_SESSION_TOOL_TOKEN!
    const pending = checkSharedToolProcessCaller(token, 42)
    await started.promise
    session.invalidateCallerBinding()
    decision.resolve(true)
    await expect(pending).resolves.toBeNull()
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
