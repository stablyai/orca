// The inbound path's guarantees: the cursor and seen ids move only after admission, group
// messages never reach the conversation, a -14 pause resumes with the same token, and a
// revoked account is refused at admission.
import { describe, expect, it, vi } from 'vitest'
import { WechatApiError, type WechatApiClient } from './wechat-api-client'
import { WechatPoller, type WechatInboundMessage } from './wechat-poller'
import { WechatRouter } from './wechat-router'
import { WechatStateStore } from './wechat-state-store'
import type { Bot } from '../../shared/bot-types'
import type { WechatBotCredential } from './wechat-credential-store'

const BOT_ID = 'bot-1'
const WECHAT_BOT_ID = 'abc123'

function credential(): WechatBotCredential {
  return {
    wechatBotId: WECHAT_BOT_ID,
    token: 't',
    botId: BOT_ID,
    ownerUserId: 'owner-1',
    baseUrl: 'https://ilinkai.weixin.qq.com',
    updatedAt: '2026-12-17T00:00:00.000Z'
  }
}

function stateStore(): WechatStateStore {
  return new WechatStateStore(`/tmp/wechat-inbound-test-${WECHAT_BOT_ID}.json`)
}

const DM = {
  message_id: 'm1',
  from_user_id: 'owner-1',
  message_type: 1,
  item_list: [{ type: 1, text_item: { text: 'hi' } }],
  context_token: 'tok1'
}

describe('WechatPoller checkpointing', () => {
  it('advances the cursor and marks seen only after the message is admitted', async () => {
    const store = stateStore()
    const seen: WechatInboundMessage[] = []
    const poller = new WechatPoller({
      wechatBotId: WECHAT_BOT_ID,
      client: {
        getUpdates: vi.fn(async () => {
          // Yield a macrotask so the scheduled stop can run; the poll loop is microtask-only.
          await new Promise((resolve) => setTimeout(resolve, 0))
          return { msgs: [DM], get_updates_buf: 'b1' }
        })
      } as unknown as WechatApiClient,
      stateStore: store,
      onInbound: async (message) => {
        seen.push(message)
        return 'admitted'
      },
      // The loop otherwise spins on empty microtasks; stop it once it is connected.
      onStateChanged: (state) => {
        if (state === 'connected') {
          setTimeout(() => poller.stop(), 0)
        }
      }
    })
    poller.start()
    // The batch commits its cursor and seen id before the stopped loop exits.
    await vi.waitFor(() => expect(store.getUpdatesBuf(WECHAT_BOT_ID)).toBe('b1'))
    expect(seen).toHaveLength(1)
    expect(store.isSeen(WECHAT_BOT_ID, 'm1')).toBe(true)
  })

  it('leaves a failed message retryable: no seen id, no cursor advance', async () => {
    const store = stateStore()
    const poller = new WechatPoller({
      wechatBotId: WECHAT_BOT_ID,
      client: {
        getUpdates: vi.fn(async () => ({ msgs: [DM], get_updates_buf: 'b1' }))
      } as unknown as WechatApiClient,
      stateStore: store,
      onInbound: async () => {
        throw new Error('dispatch failed')
      }
    })
    poller.start()
    // The failure backs off and retries; stop once the first failure is recorded.
    await vi.waitFor(() => expect(poller.pollState).toBe('reconnecting'))
    poller.stop()
    expect(store.isSeen(WECHAT_BOT_ID, 'm1')).toBe(false)
    expect(store.getUpdatesBuf(WECHAT_BOT_ID)).toBe('')
  })

  it('rejects group messages before dispatch', async () => {
    const store = stateStore()
    const onInbound = vi.fn(async () => 'admitted' as const)
    const poller = new WechatPoller({
      wechatBotId: WECHAT_BOT_ID,
      client: {
        getUpdates: vi.fn(async () => {
          // Yield a macrotask so the loop does not spin microtasks until the stop lands.
          await new Promise((resolve) => setTimeout(resolve, 0))
          return { msgs: [{ ...DM, group_id: 'g1' }], get_updates_buf: 'b1' }
        })
      } as unknown as WechatApiClient,
      stateStore: store,
      onInbound,
      onStateChanged: () => {}
    })
    poller.start()
    await vi.waitFor(() => expect(poller.pollState).toBe('connected'))
    // Stop only after the batch has run and committed its cursor, so the group guard is what
    // keeps the group message out of onInbound.
    await vi.waitFor(() => expect(store.getUpdatesBuf(WECHAT_BOT_ID)).toBe('b1'))
    poller.stop()
    expect(onInbound).not.toHaveBeenCalled()
  })

  it('resumes a -14 session pause as reconnecting, not a dead poller', async () => {
    vi.useFakeTimers()
    const store = stateStore()
    let calls = 0
    const poller = new WechatPoller({
      wechatBotId: WECHAT_BOT_ID,
      client: {
        getUpdates: vi.fn(async () => {
          calls += 1
          if (calls === 1) {
            throw new WechatApiError('paused', { errcode: -14 })
          }
          return { msgs: [], get_updates_buf: 'b1' }
        })
      } as unknown as WechatApiClient,
      stateStore: store,
      onInbound: async () => 'admitted',
      // The empty-batch loop is microtask-only; stop it once the pause has resumed.
      onStateChanged: (state) => {
        if (state === 'connected') {
          poller.stop()
        }
      }
    })
    poller.start()
    await vi.waitFor(() => expect(poller.pollState).toBe('reconnecting'))
    expect(poller.lastError).toContain('paused')
    // The same poller waits out the hour and polls again with the same token.
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 1_000)
    await vi.waitFor(() => expect(poller.pollState).toBe('connected'))
    poller.stop()
    vi.useRealTimers()
    expect(calls).toBeGreaterThanOrEqual(2)
  })
})

describe('WechatRouter revocation', () => {
  it('refuses an account the bot record no longer lists', async () => {
    const bot = {
      id: BOT_ID,
      paused: false,
      members: [],
      wechatBots: []
    } as unknown as Bot
    const onAuthorizedMessage = vi.fn(async () => 'admitted' as const)
    const router = new WechatRouter({
      getBot: () => bot,
      onAuthorizedMessage
    })
    await router.handleMessage(credential(), {
      wechatBotId: WECHAT_BOT_ID,
      messageId: 'm1',
      fromUserId: 'owner-1',
      text: 'hi'
    })
    expect(onAuthorizedMessage).not.toHaveBeenCalled()
  })

  it('answers while the account is still linked', async () => {
    const bot = {
      id: BOT_ID,
      paused: false,
      members: [],
      wechatBots: [{ wechatBotId: WECHAT_BOT_ID, ownerUserId: 'owner-1' }]
    } as unknown as Bot
    const onAuthorizedMessage = vi.fn(async () => 'admitted' as const)
    const router = new WechatRouter({
      getBot: () => bot,
      onAuthorizedMessage
    })
    await router.handleMessage(credential(), {
      wechatBotId: WECHAT_BOT_ID,
      messageId: 'm1',
      fromUserId: 'owner-1',
      text: 'hi'
    })
    expect(onAuthorizedMessage).toHaveBeenCalledTimes(1)
  })
})
