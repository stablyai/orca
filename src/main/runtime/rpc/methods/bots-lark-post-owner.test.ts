import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BotLarkPostOwner } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcContext } from '../core'
import { BOT_LARK_METHODS } from './bots-lark'
import { BOT_CHAT, installBotChatSessions } from './bots-lark-bot-chat.test-support'

const APP_ID = 'cli_a1b2c3d4e5f60001'

const BOTS = [
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the bot's id and home workspace are read.
  {
    id: 'bot-scout',
    name: 'Scout',
    folderWorkspaceId: 'ws-scout'
  } as unknown as Bot
]

async function callMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = BOT_LARK_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

function context(runtime: Record<string, unknown>): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the runtime ports named here.
  return {
    runtime: { bots: { list: () => BOTS, assertEnabled: () => {} }, ...runtime }
  } as unknown as RpcContext
}

describe('bots.lark.postOwner', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
  })

  it('posts to the paired owner only from a bot chat on this host, never from another chat or a paired device', async () => {
    installBotChatSessions()
    const post = vi.fn().mockResolvedValue({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    const ctx = context({ larkHost: { postToBotOwner: post } })
    expect(
      await callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green', to: '@owner', appId: APP_ID },
        ctx
      )
    ).toEqual({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    expect(post).toHaveBeenCalledWith({
      botId: 'bot-scout',
      text: 'nightly check is green',
      to: '@owner',
      appId: APP_ID
    })

    // A chat outside a bot's home, and a paired device (whose session ids name chats on another host).
    await expect(
      callMethod('bots.lark.postOwner', { callerSessionId: 'sess-elsewhere', text: 'hello' }, ctx)
    ).rejects.toThrow("Run this from a bot's chat.")
    await expect(
      callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'hello' },
        { ...ctx, pairedDeviceId: 'device-phone' }
      )
    ).rejects.toThrow("Run this from a bot's chat.")
    expect(post).toHaveBeenCalledTimes(1)

    // The caller chat and non-empty text are required; the destination and app are named only when given.
    const method = BOT_LARK_METHODS.find((entry) => entry.name === 'bots.lark.postOwner')
    expect(method?.share).toBe('not-shared')
    expect(BotLarkPostOwner.safeParse({ text: 'hello' }).success).toBe(false)
    expect(BotLarkPostOwner.safeParse({ callerSessionId: BOT_CHAT, text: '   ' }).success).toBe(
      false
    )
    expect(BotLarkPostOwner.safeParse({ callerSessionId: BOT_CHAT, text: 'hello' }).success).toBe(
      true
    )
  })

  it('starts the Lark host on demand for a post, and refuses when it cannot start', async () => {
    installBotChatSessions()
    const posted: unknown[] = []
    const readyHost = {
      postToBotOwner: async (input: unknown) => {
        posted.push(input)
        return { ok: true, appId: APP_ID, chatId: 'oc_dm_ada' }
      }
    }
    const withLifecycle = (ensureStarted: () => Promise<unknown>): RpcContext =>
      context({
        larkHost: null,
        larkHostLifecycle: {
          ensureStarted,
          startIfConfigured: async () => null,
          recoverWith: async () => ({ status: 'failed', reason: 'host_start_failed' }),
          credentialFilePath: () => ''
        }
      })

    // Not up yet: the lifecycle starts it, and the post goes through the host it returned.
    expect(
      await callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
        withLifecycle(async () => ({ status: 'ready', host: readyHost }))
      )
    ).toEqual({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    expect(posted).toHaveLength(1)

    // A cached startup failure is retried, and reported rather than posted.
    const attempts: string[] = []
    const failed = await callMethod(
      'bots.lark.postOwner',
      { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
      withLifecycle(async () => {
        attempts.push('start')
        return { status: 'failed', reason: 'credentials_unreadable' }
      })
    )
    expect(failed).toEqual({
      ok: false,
      refusal: 'connector_start_failed',
      error: 'credentials_unreadable'
    })
    expect(attempts).toEqual(['start'])
    expect(posted).toHaveLength(1)

    // Nothing to start and no host: the connector is off, with no post.
    const off = await callMethod(
      'bots.lark.postOwner',
      { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
      withLifecycle(async () => ({ status: 'off' }))
    )
    expect(off).toEqual({ ok: false, refusal: 'connector_off' })
    expect(posted).toHaveLength(1)

    // An explicitly blank recipient is bad input, never "the owner".
    await expect(
      callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green', to: '' },
        withLifecycle(async () => ({ status: 'ready', host: readyHost }))
      )
    ).rejects.toThrow('Name the owner to send to.')
    expect(posted).toHaveLength(1)
  })
})
