import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { WeixinMessage } from './weixin-api-types'
import type { WeixinAccountCredential } from './weixin-credential-store'
import { WeixinRouter } from './weixin-router'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000

function makeBot(): Bot {
  return BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: NOW,
    updatedAt: NOW
  })
}

function credential(patch: Partial<WeixinAccountCredential> = {}): WeixinAccountCredential {
  return {
    ilinkBotId: 'ilink-1',
    botToken: 'fake-token',
    baseUrl: 'https://ilinkai.weixin.qq.com',
    botId: 'bot-scout',
    updatedAt: '2026-12-09T00:00:00.000Z',
    ...patch
  }
}

function dm(patch: Partial<WeixinMessage> = {}): WeixinMessage {
  return {
    message_id: 101,
    from_user_id: 'wxid_owner',
    to_user_id: '',
    message_type: 1,
    context_token: 'ctx-1',
    item_list: [{ type: 1, text_item: { text: 'do the thing' } }],
    ...patch
  }
}

describe('WeixinRouter', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function harness(account = credential()): Promise<{
    router: WeixinRouter
    store: WeixinStateStore
    account: WeixinAccountCredential
  }> {
    const dir = mkdtempSync(join(tmpdir(), 'weixin-router-'))
    dirs.push(dir)
    const store = new WeixinStateStore(join(dir, 'state.json'), { persistDebounceMs: 0 })
    await store.load()
    const router = new WeixinRouter({
      stateStore: store,
      getAccount: () => account,
      getBot: () => makeBot(),
      now: () => NOW
    })
    return { router, store, account }
  }

  it('routes a confirmed owner DM and binds its reply context', async () => {
    const { router, store } = await harness(credential({ ownerUserId: 'wxid_owner' }))
    const decision = await router.route(credential({ ownerUserId: 'wxid_owner' }), dm())
    expect(decision.kind).toBe('message')
    if (decision.kind === 'message') {
      expect(decision.text).toBe('do the thing')
      expect(decision.externalId).toBe('weixin:ilink-1:wxid_owner')
      expect(decision.isNewThread).toBe(true)
      expect(decision.role).toBe('owner')
      expect(decision.contextToken).toBe('ctx-1')
    }
    expect(store.getReplyBinding('ilink-1', 'm:101')).toMatchObject({
      contextToken: 'ctx-1',
      userId: 'wxid_owner',
      externalId: 'weixin:ilink-1:wxid_owner'
    })
  })

  it('never wakes the bot for an unconfirmed owner, and never claims the first sender', async () => {
    const { router, store } = await harness()
    const first = await router.route(credential(), dm({ message_id: 1, from_user_id: 'wxid_a' }))
    expect(first).toEqual({ kind: 'ignore', reason: 'no_owner' })
    expect(store.getPendingOwner('ilink-1')?.userId).toBe('wxid_a')
    const second = await router.route(credential(), dm({ message_id: 2, from_user_id: 'wxid_b' }))
    expect(second).toEqual({ kind: 'ignore', reason: 'no_owner' })
    expect(store.getPendingOwner('ilink-1')?.userId).toBe('wxid_a')
    expect(store.getReplyBinding('ilink-1', 'm:1')).toBeNull()
  })

  it('ignores everyone but the confirmed owner', async () => {
    const { router, store } = await harness(credential({ ownerUserId: 'wxid_owner' }))
    const decision = await router.route(
      credential({ ownerUserId: 'wxid_owner' }),
      dm({ from_user_id: 'wxid_stranger', context_token: 'ctx-x' })
    )
    expect(decision).toEqual({ kind: 'ignore', reason: 'not_owner' })
    expect(store.getReplyBinding('ilink-1', 'm:101')).toBeNull()
    expect(store.getPendingOwner('ilink-1')).toBeNull()
  })

  it('refuses group messages, bot echoes and non-text messages', async () => {
    const { router } = await harness(credential({ ownerUserId: 'wxid_owner' }))
    const group = await router.route(
      credential({ ownerUserId: 'wxid_owner' }),
      dm({ message_id: 1, group_id: 'group-1' })
    )
    expect(group).toEqual({ kind: 'ignore', reason: 'group_message' })
    const echo = await router.route(
      credential({ ownerUserId: 'wxid_owner' }),
      dm({ message_id: 2, message_type: 2 })
    )
    expect(echo).toEqual({ kind: 'ignore', reason: 'from_bot' })
    const image = await router.route(
      credential({ ownerUserId: 'wxid_owner' }),
      dm({ message_id: 3, item_list: [{ type: 2 }] })
    )
    expect(image).toEqual({ kind: 'ignore', reason: 'no_text' })
  })

  it("handles a replayed message once and keeps each message's own context", async () => {
    const confirmed = credential({ ownerUserId: 'wxid_owner' })
    const { router, store } = await harness(confirmed)
    expect((await router.route(confirmed, dm())).kind).toBe('message')
    expect(await router.route(confirmed, dm())).toEqual({ kind: 'ignore', reason: 'duplicate' })
    const next = await router.route(confirmed, dm({ message_id: 102, context_token: 'ctx-2' }))
    expect(next.kind).toBe('message')
    if (next.kind === 'message') {
      expect(next.isNewThread).toBe(false)
      expect(next.messageKey).toBe('m:102')
    }
    // Two messages, two contexts: the newest one never replaces the earlier message's.
    expect(store.getReplyBinding('ilink-1', 'm:101')?.contextToken).toBe('ctx-1')
    expect(store.getReplyBinding('ilink-1', 'm:102')?.contextToken).toBe('ctx-2')
  })

  it('does not answer a message without a context token, and says why', async () => {
    const confirmed = credential({ ownerUserId: 'wxid_owner' })
    const { router } = await harness(confirmed)
    const decision = await router.route(confirmed, dm({ context_token: undefined }))
    expect(decision).toEqual({ kind: 'ignore', reason: 'no_context' })
    const noId = await router.route(
      confirmed,
      dm({ message_id: undefined, client_id: undefined, context_token: 'ctx-3' })
    )
    expect(noId).toEqual({ kind: 'ignore', reason: 'no_message_id' })
  })

  it('counts refusals for the account they came from only', async () => {
    const confirmed = credential({ ownerUserId: 'wxid_owner' })
    const { router } = await harness(confirmed)
    await router.route(confirmed, dm({ group_id: 'group-1' }))
    expect(router.recentIgnores('ilink-1').map((entry) => entry.reason)).toEqual(['group_message'])
    expect(router.recentIgnores('ilink-2')).toEqual([])
  })
})
